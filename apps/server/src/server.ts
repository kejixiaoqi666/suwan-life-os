import { createReadStream } from "node:fs";
import { access, readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { startOutboxDispatcher } from "./outbox-dispatcher.js";
import { createLifeStorage } from "./storage-factory.js";
import { simulateTick } from "./simulator.js";
import { consumeRealTickSlice } from "./time.js";
import { replyTo } from "./dialogue.js";
import { createLettaAdapterFromEnvironment } from "./letta-client.js";
import { redactSecrets } from "./memory.js";
import {
  availableWorldPlaces,
  CAPABILITY_CATALOG,
  moveInWorld,
  publicCapabilityStatus,
  runCapabilityCycle,
  syncCapabilityBridge,
} from "./capabilities.js";
import {
  applyConversationRelationship,
  applyDailyMaintenance,
  type MaintenanceResult,
} from "./life-maintenance.js";
import { toPublicEvent, toPublicState } from "./public-state.js";
import {
  isAllowedOrigin,
  isBearerAuthorized,
  isOwnerAuthorized,
  SlidingWindowRateLimiter,
} from "./security.js";
import {
  assertOperationId,
  type CommitResult,
  IdempotencyConflictError,
} from "./storage.js";
import type { CapabilityId, LifeEvent, Memory } from "./types.js";

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "127.0.0.1";
if (
  process.env.NODE_ENV === "production" &&
  (!process.env.OWNER_TOKEN || process.env.OWNER_TOKEN.length < 32)
) {
  throw new Error(
    "生产环境必须设置至少 32 个字符的 OWNER_TOKEN，拒绝弱口令或匿名开放控制接口。",
  );
}
if (
  process.env.CAPABILITY_BRIDGE_TOKEN &&
  process.env.CAPABILITY_BRIDGE_TOKEN.length < 32
) {
  throw new Error("CAPABILITY_BRIDGE_TOKEN 必须至少 32 个字符。");
}

const store = await createLifeStorage();
const lettaAdapter = createLettaAdapterFromEnvironment();
if (
  (process.env.LETTA_QUERY_ENABLED === "true" ||
    process.env.LETTA_SYNC_PRIVATE === "true") &&
  !lettaAdapter.configured
)
  throw new Error(
    "启用 Letta 查询或私密同步前必须同时配置 LETTA_BASE_URL 和 LETTA_AGENT_ID。",
  );
const clients = new Set<ServerResponse>();
const clientOwners = new Map<ServerResponse, string>();
const chatLimiter = new SlidingWindowRateLimiter(12, 60_000);
const authLimiter = new SlidingWindowRateLimiter(20, 60_000);
const webRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../web/dist",
);
let schedulerHealthy = true;
let shuttingDown = false;

const clientKey = (req: IncomingMessage) => {
  if (process.env.TRUST_PROXY === "true") {
    const forwarded = req.headers["x-forwarded-for"]
      ?.toString()
      .split(",")[0]
      .trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || "unknown";
};

const dropClient = (client: ServerResponse) => {
  clients.delete(client);
  clientOwners.delete(client);
  try {
    client.end();
  } catch {}
};

const sendJson = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data));
};

const broadcast = (event: string, data: unknown, id?: string) => {
  const safeId = id?.replace(/[\r\n]/g, "");
  const payload = `${safeId ? `id: ${safeId}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    try {
      if (!client.write(payload)) {
        dropClient(client);
      }
    } catch {
      dropClient(client);
    }
  }
};

const outboxDispatcher = startOutboxDispatcher(store, async (item) => {
  if (item.topic === "state.changed") {
    const state = await store.readState();
    const requestedRevision = Number(item.payload.revision ?? 0);
    if (state.lifeMeta.revision < requestedRevision)
      throw new Error("状态修订尚未可见");
    broadcast(
      "state",
      toPublicState(state),
      `state:${state.lifeMeta.revision}`,
    );
    return;
  }
  const event = item.payload.event as LifeEvent | undefined;
  if (!event?.id) throw new Error("事件 outbox 缺少稳定事件 ID");
  broadcast("event", toPublicEvent(event), event.id);
});

const body = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new RequestError(413, "请求内容过大");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(
      Buffer.concat(chunks).toString("utf8"),
    ) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      throw new RequestError(400, "请求 JSON 顶层必须是对象");
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "请求不是有效 JSON");
  }
};

const safeText = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const operationIdFor = (req: IncomingMessage, scope: string) => {
  const header = req.headers["idempotency-key"];
  const supplied = Array.isArray(header) ? header[0] : header;
  const prefix = `${scope}:`;
  const normalized = supplied?.trim();
  const rawKey =
    normalized && normalized.startsWith(prefix)
      ? normalized.slice(prefix.length)
      : normalized || randomUUID();
  if (rawKey.length > 96) throw new RequestError(400, "幂等键过长");
  try {
    const responseKey = assertOperationId(rawKey);
    return {
      id: assertOperationId(`${scope}:${responseKey}`),
      responseKey,
    };
  } catch {
    throw new RequestError(400, "幂等键格式无效");
  }
};

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

const operationHash = (scope: string, payload: unknown) =>
  createHash("sha256")
    .update(`${scope}\n${canonicalJson(payload)}`, "utf8")
    .digest("hex");

const requireOwner = (req: IncomingMessage, res: ServerResponse) => {
  if (!isAllowedOrigin(req)) {
    sendJson(res, 403, { error: "请求来源不受信任" });
    return false;
  }
  if (!isOwnerAuthorized(req)) {
    if (!authLimiter.allow(clientKey(req))) {
      sendJson(res, 429, { error: "认证失败次数过多，请稍后再试" });
      return false;
    }
    sendJson(res, 401, { error: "需要所有者令牌", requiresOwnerToken: true });
    return false;
  }
  return true;
};

const requireCapabilityIngress = (
  req: IncomingMessage,
  res: ServerResponse,
) => {
  if (
    process.env.CAPABILITY_BRIDGE_TOKEN &&
    isBearerAuthorized(req, process.env.CAPABILITY_BRIDGE_TOKEN)
  ) {
    return true;
  }
  return requireOwner(req, res);
};

async function lifeTick() {
  if (shuttingDown) return;
  const startedAt = Date.now();
  let nextDelay = 15_000;
  try {
    if ((await store.readState()).paused) {
      schedulerHealthy = true;
      return;
    }
    const committed = await store.transact({
      id: `tick:${startedAt}`,
      kind: "tick",
      requestHash: operationHash("tick", { startedAt }),
      apply(transaction) {
        const draft = transaction.state;
        if (draft.paused) {
          transaction.noChange();
          return { advanced: false, catchUpPending: false };
        }
        const slice = consumeRealTickSlice(
          draft.lifeMeta.lastRealTickAt,
          startedAt,
        );
        if (slice.consumedMs <= 0) {
          if (
            slice.checkpointReset &&
            draft.lifeMeta.lastRealTickAt !== slice.checkpoint
          ) {
            draft.lifeMeta.lastRealTickAt = slice.checkpoint;
            return { advanced: false, catchUpPending: false };
          }
          transaction.noChange();
          return { advanced: false, catchUpPending: false };
        }
        draft.lifeMeta.lastRealTickAt = slice.checkpoint;
        const result = simulateTick(draft, slice.consumedMs / 1_000);
        Object.assign(draft, result.state);
        const maintenance: MaintenanceResult = applyDailyMaintenance(draft);
        const capabilityCycle = runCapabilityCycle(draft, new Date(startedAt));
        const events = [
          result.event,
          maintenance.event,
          ...capabilityCycle.events,
        ].filter((event): event is LifeEvent => Boolean(event));
        transaction.addEvents(...events);
        if (maintenance.memory) transaction.mergeMemories(maintenance.memory);
        if (capabilityCycle.memories.length)
          transaction.mergeMemories(...capabilityCycle.memories);
        const revision = draft.lifeMeta.revision + 1;
        transaction.enqueue({
          topic: "state.changed",
          payload: { revision },
        });
        for (const event of events)
          transaction.enqueue({
            topic: "event.created",
            payload: { revision, event: toPublicEvent(event) },
          });
        return { advanced: true, catchUpPending: slice.remainingMs > 0 };
      },
    });
    if (committed.result.advanced) outboxDispatcher.wake();
    if (committed.result.catchUpPending) nextDelay = 250;
    schedulerHealthy = true;
  } catch (error) {
    schedulerHealthy = false;
    console.error("life tick failed", {
      name: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : "unknown",
    });
  } finally {
    if (!shuttingDown)
      setTimeout(
        lifeTick,
        Math.max(
          nextDelay < 1_000 ? 50 : 1_000,
          nextDelay - (Date.now() - startedAt),
        ),
      ).unref();
  }
}
setTimeout(lifeTick, 15_000).unref();

interface ChatOperationResult {
  reply: string;
  recalledMemoryIds: string[];
}

const activeChatJobs = new Map<
  string,
  {
    requestHash: string;
    promise: Promise<CommitResult<ChatOperationResult>>;
  }
>();

async function commitChat(
  operationId: string,
  requestHash: string,
  message: string,
): Promise<CommitResult<ChatOperationResult>> {
  const before = await store.readState();
  const localMemories = await store.searchMemories(message, 8);
  let externalMemories: Awaited<ReturnType<typeof lettaAdapter.searchArchive>> =
    [];
  if (lettaAdapter.queryEnabled) {
    try {
      externalMemories = await lettaAdapter.searchArchive(message, 6);
    } catch (error) {
      console.warn("letta archival search failed", {
        name: error instanceof Error ? error.name : "UnknownError",
        message:
          error instanceof Error
            ? error.message.replace(/Bearer\s+\S+/gi, "Bearer [已隐藏]")
            : "unknown",
      });
    }
  }
  const relevant = [...localMemories, ...externalMemories]
    .sort((left, right) => right.score - left.score)
    .slice(0, 10);
  // 模型调用必须在事务外；数据库锁不能被外部网络请求长期占用。
  const result = await replyTo(message, before, relevant);
  const now = new Date();
  const eventId = randomUUID();
  return store.transact({
    id: operationId,
    kind: "chat",
    requestHash,
    apply(transaction) {
      const draft = transaction.state;
      const event: LifeEvent = {
        id: eventId,
        type: "conversation",
        summary: "你和苏晚完成了一段私人对话。",
        at: now.toISOString(),
        simulatedAt: draft.simulatedAt,
      };
      const index = draft.relationships.findIndex(
        (relation) => relation.id === "user",
      );
      if (index >= 0)
        draft.relationships[index] = applyConversationRelationship(
          draft.relationships[index],
          message,
          now,
        );
      transaction.addEvents(event);
      transaction.mergeMemories(...result.memories);
      const revision = draft.lifeMeta.revision + 1;
      transaction.enqueue(
        { topic: "state.changed", payload: { revision } },
        {
          topic: "event.created",
          payload: { revision, event: toPublicEvent(event) },
        },
      );
      return {
        reply: result.reply,
        recalledMemoryIds: result.recalledMemoryIds,
      };
    },
  });
}

setInterval(() => {
  for (const client of clients) {
    try {
      if (!client.write(": heartbeat\n\n")) dropClient(client);
    } catch {
      dropClient(client);
    }
  }
}, 25_000).unref();

const server = createServer(async (req, res) => {
  const requestId = randomUUID();
  res.setHeader("x-request-id", requestId);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader(
    "permissions-policy",
    "camera=(self), microphone=(self), geolocation=()",
  );
  res.setHeader(
    "content-security-policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  );

  try {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === "/api/health") {
      const state = await store.readState();
      return sendJson(res, schedulerHealthy ? 200 : 503, {
        ok: schedulerHealthy,
        name: "suwan-life-os",
        version: "0.5.0",
        storage: process.env.STORAGE_DRIVER || "file",
        revision: state.lifeMeta.revision,
      });
    }
    if (url.pathname === "/api/auth" && req.method === "GET")
      return sendJson(res, 200, { required: Boolean(process.env.OWNER_TOKEN) });
    if (url.pathname === "/api/state" && req.method === "GET")
      return sendJson(res, 200, toPublicState(await store.readState()));
    if (url.pathname === "/api/capabilities" && req.method === "GET") {
      const state = await store.readState();
      return sendJson(res, 200, {
        version: 1,
        integrations: publicCapabilityStatus(state),
        world: {
          ...state.capabilities.world,
          places: availableWorldPlaces(),
        },
        plans: state.capabilities.plans.slice(-20),
        socialFeed: state.capabilities.socialFeed.slice(-20).reverse(),
        body: state.capabilities.body,
      });
    }
    if (url.pathname === "/api/events" && req.method === "GET")
      return sendJson(
        res,
        200,
        (
          await store.recentEvents(
            Number.isFinite(Number(url.searchParams.get("limit")))
              ? Number(url.searchParams.get("limit"))
              : 30,
          )
        ).map(toPublicEvent),
      );
    if (url.pathname === "/api/stream" && req.method === "GET") {
      if (clients.size >= 100)
        return sendJson(res, 503, { error: "实时连接已达上限" });
      const owner = clientKey(req);
      const connectionsForOwner = [...clientOwners.values()].filter(
        (value) => value === owner,
      ).length;
      if (connectionsForOwner >= 5)
        return sendJson(res, 429, { error: "单个来源的实时连接已达上限" });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write(
        `event: state\ndata: ${JSON.stringify(toPublicState(await store.readState()))}\n\n`,
      );
      clients.add(res);
      clientOwners.set(res, owner);
      const cleanup = () => dropClient(res);
      req.on("close", cleanup);
      res.on("error", cleanup);
      return;
    }
    if (url.pathname === "/api/control" && req.method === "POST") {
      if (!requireOwner(req, res)) return;
      const input = await body(req);
      const operation = operationIdFor(req, "control");
      const eventId = randomUUID();
      const commit = await store.transact({
        id: operation.id,
        kind: "control",
        requestHash: operationHash("control", input),
        apply(transaction) {
          const draft = transaction.state;
          let changed = false;
          if (
            typeof input.paused === "boolean" &&
            input.paused !== draft.paused
          ) {
            draft.paused = input.paused;
            changed = true;
            if (!draft.paused)
              draft.lifeMeta.lastRealTickAt = new Date().toISOString();
          }
          if (
            typeof input.speed === "number" &&
            [1, 4, 12, 60].includes(input.speed) &&
            input.speed !== draft.speed
          ) {
            draft.speed = input.speed;
            changed = true;
          }
          if (!changed) {
            transaction.noChange();
            return { changed: false };
          }
          const event: LifeEvent = {
            id: eventId,
            type: "system",
            summary: `生活控制更新：${draft.paused ? "暂停" : "运行"}，${draft.speed}× 时间。`,
            at: new Date().toISOString(),
            simulatedAt: draft.simulatedAt,
          };
          const revision = draft.lifeMeta.revision + 1;
          transaction.addEvents(event);
          transaction.enqueue(
            { topic: "state.changed", payload: { revision } },
            {
              topic: "event.created",
              payload: { revision, event: toPublicEvent(event) },
            },
          );
          return { changed: true };
        },
      });
      res.setHeader("idempotency-key", operation.responseKey);
      if (commit.duplicate) res.setHeader("x-idempotent-replay", "true");
      if (commit.result.changed) outboxDispatcher.wake();
      return sendJson(res, 200, toPublicState(commit.state));
    }
    if (url.pathname === "/api/world/move" && req.method === "POST") {
      if (!requireOwner(req, res)) return;
      const input = await body(req);
      const placeId = safeText(input.placeId, 80);
      if (!availableWorldPlaces().some((item) => item.id === placeId))
        return sendJson(res, 400, { error: "未知生活地点" });
      const operation = operationIdFor(req, "world");
      const commit = await store.transact({
        id: operation.id,
        kind: "world",
        requestHash: operationHash("world", { placeId }),
        apply(transaction) {
          const event = moveInWorld(transaction.state, placeId);
          if (!event) {
            transaction.noChange();
            return { moved: false };
          }
          const revision = transaction.state.lifeMeta.revision + 1;
          transaction.addEvents(event);
          transaction.enqueue(
            { topic: "state.changed", payload: { revision } },
            {
              topic: "event.created",
              payload: { revision, event: toPublicEvent(event) },
            },
          );
          return { moved: true };
        },
      });
      res.setHeader("idempotency-key", operation.responseKey);
      if (commit.duplicate) res.setHeader("x-idempotent-replay", "true");
      if (commit.result.moved) outboxDispatcher.wake();
      return sendJson(res, 200, {
        moved: commit.result.moved,
        state: toPublicState(commit.state),
      });
    }
    if (url.pathname === "/api/chat" && req.method === "POST") {
      if (!requireOwner(req, res)) return;
      const input = await body(req);
      const message = safeText(input.message, 1000);
      if (!message) return sendJson(res, 400, { error: "消息不能为空" });
      const operation = operationIdFor(req, "chat");
      const requestHash = operationHash("chat", { message });
      const replay = await store.findOperation<ChatOperationResult>(
        operation.id,
        requestHash,
      );
      if (replay) {
        res.setHeader("idempotency-key", operation.responseKey);
        res.setHeader("x-idempotent-replay", "true");
        return sendJson(res, 200, {
          reply: replay.result.reply,
          recalledMemoryIds: replay.result.recalledMemoryIds,
          state: toPublicState(replay.state),
        });
      }

      let joined = false;
      let job = activeChatJobs.get(operation.id);
      if (job) {
        if (job.requestHash !== requestHash)
          throw new IdempotencyConflictError();
        joined = true;
      } else {
        if (!chatLimiter.allow(clientKey(req)))
          return sendJson(res, 429, {
            error: "说得有点快，请稍后再继续这段对话",
          });
        const promise = (async () => {
          try {
            return await commitChat(operation.id, requestHash, message);
          } finally {
            activeChatJobs.delete(operation.id);
          }
        })();
        job = { requestHash, promise };
        activeChatJobs.set(operation.id, job);
      }

      const commit = await job.promise;
      res.setHeader("idempotency-key", operation.responseKey);
      if (joined || commit.duplicate)
        res.setHeader("x-idempotent-replay", "true");
      outboxDispatcher.wake();
      return sendJson(res, 200, {
        reply: commit.result.reply,
        recalledMemoryIds: commit.result.recalledMemoryIds,
        state: toPublicState(commit.state),
      });
    }
    if (url.pathname === "/api/private/approvals" && req.method === "GET") {
      if (!requireOwner(req, res)) return;
      return sendJson(res, 200, (await store.readState()).approvals);
    }
    if (url.pathname === "/api/private/memories" && req.method === "GET") {
      if (!requireOwner(req, res)) return;
      const query = safeText(url.searchParams.get("q"), 500);
      const limit = Math.max(
        1,
        Math.min(100, Number(url.searchParams.get("limit")) || 30),
      );
      const layer = url.searchParams.get("layer");
      const status = url.searchParams.get("status");
      const sensitivity = url.searchParams.get("sensitivity");
      if (layer && !["event", "fact", "reflection"].includes(layer))
        return sendJson(res, 400, { error: "无效记忆层级" });
      if (status && !["active", "superseded", "retracted"].includes(status))
        return sendJson(res, 400, { error: "无效记忆状态" });
      if (sensitivity && !["normal", "private", "secret"].includes(sensitivity))
        return sendJson(res, 400, { error: "无效敏感级别" });
      if (!query)
        return sendJson(res, 200, {
          query: "",
          results: (
            await store.listMemories({
              limit,
              layer: layer as Memory["layer"] | undefined,
              status: status as Memory["status"] | undefined,
              sensitivity: sensitivity as Memory["sensitivity"] | undefined,
            })
          ).map((memory) => ({ memory })),
        });
      const results = (await store.searchMemories(query, limit)).filter(
        (item) =>
          (!layer || item.memory.layer === layer) &&
          (!status || item.memory.status === status) &&
          (!sensitivity || item.memory.sensitivity === sensitivity),
      );
      return sendJson(res, 200, {
        query,
        results: results.map((item) => ({
          score: item.score,
          signals: item.signals,
          memory: item.memory,
        })),
      });
    }
    const memoryCorrectionMatch = url.pathname.match(
      /^\/api\/private\/memories\/([^/]+)\/correct$/,
    );
    if (memoryCorrectionMatch && req.method === "POST") {
      if (!requireOwner(req, res)) return;
      const memoryId = memoryCorrectionMatch[1];
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(memoryId))
        return sendJson(res, 400, { error: "记忆编号格式无效" });
      const target = await store.getMemory(memoryId);
      if (!target) return sendJson(res, 404, { error: "记忆不存在" });
      if (
        target.status !== "active" ||
        target.layer !== "fact" ||
        !target.factKey
      )
        return sendJson(res, 409, {
          error: "只有当前有效的事实记忆可以更正",
        });
      const input = await body(req);
      const content = safeText(input.content, 1_000);
      const reason = safeText(input.reason, 300);
      if (!content) return sendJson(res, 400, { error: "更正内容不能为空" });
      if (redactSecrets(content).redacted)
        return sendJson(res, 400, {
          error: "更正内容疑似包含令牌、密码或其他敏感凭据",
        });
      if (content === target.content)
        return sendJson(res, 400, { error: "更正内容没有变化" });
      const operation = operationIdFor(req, "memory");
      const now = new Date();
      const replacement: Memory = {
        ...target,
        id: randomUUID(),
        content,
        confidence: 1,
        createdAt: now.toISOString(),
        tags: [...new Set([...target.tags, "人工更正"])].slice(0, 32),
        source: "system",
        status: "active",
        supersedesId: target.id,
        accessCount: 0,
        lastAccessedAt: undefined,
      };
      const eventId = randomUUID();
      const commit = await store.transact({
        id: operation.id,
        kind: "memory",
        requestHash: operationHash("memory-correction", {
          memoryId,
          content,
          reason,
        }),
        apply(transaction) {
          const event: LifeEvent = {
            id: eventId,
            type: "system",
            summary: reason
              ? `一条事实记忆已人工更正：${reason.slice(0, 120)}`
              : "一条事实记忆已由所有者人工更正。",
            at: now.toISOString(),
            simulatedAt: transaction.state.simulatedAt,
          };
          const revision = transaction.state.lifeMeta.revision + 1;
          transaction.mergeMemories(replacement);
          transaction.addEvents(event);
          transaction.enqueue(
            { topic: "state.changed", payload: { revision } },
            {
              topic: "event.created",
              payload: { revision, event: toPublicEvent(event) },
            },
          );
          return { corrected: true, memoryId: replacement.id };
        },
      });
      res.setHeader("idempotency-key", operation.responseKey);
      if (commit.duplicate) res.setHeader("x-idempotent-replay", "true");
      outboxDispatcher.wake();
      return sendJson(res, 200, {
        ...commit.result,
        memory: commit.memories.find(
          (memory) => memory.id === commit.result.memoryId,
        ),
      });
    }
    const integrationSyncMatch = url.pathname.match(
      /^\/api\/private\/integrations\/([^/]+)\/sync$/,
    );
    if (integrationSyncMatch && req.method === "POST") {
      if (!requireOwner(req, res)) return;
      const id = integrationSyncMatch[1] as CapabilityId;
      if (!CAPABILITY_CATALOG.some((item) => item.id === id))
        return sendJson(res, 404, { error: "能力不存在" });
      const state = await store.readState();
      const result =
        id === "letta" && lettaAdapter.configured
          ? await lettaAdapter.syncCoreState(state)
          : await syncCapabilityBridge(id, state);
      const operation = operationIdFor(req, "capability");
      const commit = await store.transact({
        id: operation.id,
        kind: "capability",
        requestHash: operationHash("capability-sync", { id }),
        apply(transaction) {
          const runtime = transaction.state.capabilities.runtimes[id];
          runtime.lastRunAt = new Date().toISOString();
          runtime.runCount += 1;
          runtime.status = result.connected
            ? "active"
            : result.status === null
              ? "offline"
              : "degraded";
          runtime.lastError = result.connected
            ? undefined
            : result.status === null
              ? "未配置外部桥接地址"
              : `桥接返回 HTTP ${result.status}`;
          transaction.enqueue({
            topic: "state.changed",
            payload: {
              revision: transaction.state.lifeMeta.revision + 1,
            },
          });
          return result;
        },
      });
      res.setHeader("idempotency-key", operation.responseKey);
      if (commit.duplicate) res.setHeader("x-idempotent-replay", "true");
      outboxDispatcher.wake();
      return sendJson(res, 200, {
        ...commit.result,
        integration: publicCapabilityStatus(commit.state).find(
          (item) => item.id === id,
        ),
      });
    }
    const integrationEventMatch = url.pathname.match(
      /^\/api\/private\/integrations\/([^/]+)\/events$/,
    );
    if (integrationEventMatch && req.method === "POST") {
      if (!requireCapabilityIngress(req, res)) return;
      const id = integrationEventMatch[1] as CapabilityId;
      if (!CAPABILITY_CATALOG.some((item) => item.id === id))
        return sendJson(res, 404, { error: "能力不存在" });
      const input = await body(req);
      const summary = safeText(input.summary, 500);
      if (!summary) return sendJson(res, 400, { error: "事件内容不能为空" });
      const eventType =
        id === "oasis" ? "social" : id === "ai-town" ? "world" : "capability";
      const remember = input.remember === true;
      const operation = operationIdFor(req, "capability");
      const eventId = randomUUID();
      const commit = await store.transact({
        id: operation.id,
        kind: "capability",
        requestHash: operationHash("capability-event", {
          id,
          summary,
          remember,
        }),
        apply(transaction) {
          const event: LifeEvent = {
            id: eventId,
            type: eventType,
            summary,
            at: new Date().toISOString(),
            simulatedAt: transaction.state.simulatedAt,
          };
          transaction.addEvents(event);
          if (remember) {
            const memory: Memory = {
              id: randomUUID(),
              layer: "event",
              content: summary,
              importance: 0.58,
              confidence: 0.9,
              createdAt: transaction.state.simulatedAt,
              tags: ["能力桥接", id],
              source: "life",
              sensitivity: "private",
              status: "active",
              accessCount: 0,
            };
            transaction.mergeMemories(memory);
          }
          const runtime = transaction.state.capabilities.runtimes[id];
          runtime.status = "active";
          runtime.lastRunAt = new Date().toISOString();
          runtime.runCount += 1;
          delete runtime.lastError;
          const revision = transaction.state.lifeMeta.revision + 1;
          transaction.enqueue(
            { topic: "state.changed", payload: { revision } },
            {
              topic: "event.created",
              payload: { revision, event: toPublicEvent(event) },
            },
          );
          return { accepted: true, eventId };
        },
      });
      res.setHeader("idempotency-key", operation.responseKey);
      if (commit.duplicate) res.setHeader("x-idempotent-replay", "true");
      outboxDispatcher.wake();
      return sendJson(res, 202, commit.result);
    }
    const decisionMatch = url.pathname.match(
      /^\/api\/private\/approvals\/([^/]+)\/decision$/,
    );
    if (decisionMatch && req.method === "POST") {
      if (!requireOwner(req, res)) return;
      const input = await body(req);
      const decision = input.decision;
      if (decision !== "approved" && decision !== "rejected")
        return sendJson(res, 400, { error: "无效审批决定" });
      const operation = operationIdFor(req, "approval");
      const commit = await store.transact({
        id: operation.id,
        kind: "approval",
        requestHash: operationHash("approval", {
          approvalId: decisionMatch[1],
          decision,
        }),
        apply(transaction) {
          const approval = transaction.state.approvals.find(
            (item) => item.id === decisionMatch[1] && item.status === "pending",
          );
          if (!approval) {
            transaction.noChange();
            return { found: false };
          }
          approval.status = decision;
          approval.decidedAt = new Date().toISOString();
          transaction.enqueue({
            topic: "state.changed",
            payload: { revision: transaction.state.lifeMeta.revision + 1 },
          });
          return { found: true };
        },
      });
      res.setHeader("idempotency-key", operation.responseKey);
      if (commit.duplicate) res.setHeader("x-idempotent-replay", "true");
      if (!commit.result.found)
        return sendJson(res, 404, { error: "审批不存在或已经处理" });
      outboxDispatcher.wake();
      return sendJson(res, 200, {
        ok: true,
        approvalSummary: toPublicState(commit.state).approvalSummary,
      });
    }

    if (req.method === "GET") {
      const relative =
        url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
      const file = path.resolve(webRoot, relative);
      const fromRoot = path.relative(webRoot, file);
      if (fromRoot.startsWith("..") || path.isAbsolute(fromRoot))
        return sendJson(res, 403, { error: "禁止访问" });
      try {
        await access(file);
        const ext = path.extname(file);
        const contentType =
          ext === ".js"
            ? "text/javascript"
            : ext === ".css"
              ? "text/css"
              : ext === ".svg"
                ? "image/svg+xml"
                : "text/html";
        const immutable = /\/assets\/.+-[A-Za-z0-9_-]+\./.test(url.pathname);
        res.writeHead(200, {
          "content-type": `${contentType}; charset=utf-8`,
          "cache-control": immutable
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        });
        return createReadStream(file).pipe(res);
      } catch {
        try {
          const html = await readFile(path.join(webRoot, "index.html"));
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-cache",
          });
          return res.end(html);
        } catch {
          return sendJson(res, 404, {
            error: "网页尚未构建，请运行 npm run dev 或 npm run build",
          });
        }
      }
    }
    return sendJson(res, 404, { error: "接口不存在" });
  } catch (error) {
    if (error instanceof RequestError)
      return sendJson(res, error.status, { error: error.message, requestId });
    if (error instanceof IdempotencyConflictError)
      return sendJson(res, 409, {
        error: "这个幂等键已经用于另一条请求，请生成新键后重试",
        requestId,
      });
    console.error("request failed", {
      requestId,
      name: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : "unknown",
    });
    return sendJson(res, 500, {
      error: "服务器暂时无法完成请求",
      requestId,
    });
  }
});

server.listen(port, host, () => {
  console.log(`苏晚 Life OS 已启动：http://${host}:${port}`);
});

const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 10_000);
  deadline.unref();
  void (async () => {
    for (const client of clients) client.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await outboxDispatcher.stop();
    await store.close();
    clearTimeout(deadline);
    process.exit(0);
  })();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
