import { createReadStream } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { LifeStore } from "./store.js";
import { simulateTick } from "./simulator.js";
import { replyTo } from "./dialogue.js";
import type { LifeEvent, ViewMode } from "./types.js";

const port = Number(process.env.PORT || 8787);
const store = new LifeStore();
await store.init();
const clients = new Set<ServerResponse>();
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");

const sendJson = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};

const broadcast = (event: string, data: unknown) => {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) client.write(payload);
};

const body = async (req: import("node:http").IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error("请求内容过大");
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
};

const safeText = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

setInterval(async () => {
  const before = store.get();
  const result = simulateTick(before, 15);
  if (before.paused) return;
  const next = await store.update((draft) => Object.assign(draft, result.state));
  if (result.event) await store.addEvent(result.event);
  broadcast("state", next);
  if (result.event) broadcast("event", result.event);
}, 15_000).unref();

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("permissions-policy", "camera=(self), microphone=(self), geolocation=() ");

  try {
    if (url.pathname === "/api/health") return sendJson(res, 200, { ok: true, name: "suwan-life-os", version: "0.1.0" });
    if (url.pathname === "/api/state" && req.method === "GET") return sendJson(res, 200, store.get());
    if (url.pathname === "/api/events" && req.method === "GET") return sendJson(res, 200, await store.recentEvents(Number(url.searchParams.get("limit") || 30)));
    if (url.pathname === "/api/stream" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(`event: state\ndata: ${JSON.stringify(store.get())}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (url.pathname === "/api/control" && req.method === "POST") {
      const input = await body(req);
      const modes: ViewMode[] = ["pixel", "avatar", "video", "society"];
      const next = await store.update((draft) => {
        if (typeof input.paused === "boolean") draft.paused = input.paused;
        if (typeof input.speed === "number" && [1, 4, 12, 60].includes(input.speed)) draft.speed = input.speed;
        if (modes.includes(input.viewMode)) draft.viewMode = input.viewMode;
      });
      broadcast("state", next);
      return sendJson(res, 200, next);
    }
    if (url.pathname === "/api/chat" && req.method === "POST") {
      const input = await body(req);
      const message = safeText(input.message, 1000);
      if (!message) return sendJson(res, 400, { error: "消息不能为空" });
      const result = await replyTo(message, store.get());
      const now = new Date();
      const event: LifeEvent = {
        id: randomUUID(), type: "conversation", summary: `你和苏晚聊了：“${message.slice(0, 80)}”`,
        at: now.toISOString(), simulatedAt: store.get().simulatedAt
      };
      const next = await store.update((draft) => {
        draft.memories = [...draft.memories, result.memory].slice(-5000);
        const user = draft.relationships.find((relation) => relation.id === "user");
        if (user) {
          user.lastInteraction = now.toISOString();
          user.trust = Math.min(100, user.trust + 0.05);
        }
      });
      await store.addEvent(event);
      broadcast("state", next);
      broadcast("event", event);
      return sendJson(res, 200, { reply: result.reply, state: next });
    }

    if (req.method === "GET") {
      const relative = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
      const file = path.resolve(webRoot, relative);
      if (!file.startsWith(webRoot)) return sendJson(res, 403, { error: "禁止访问" });
      try {
        await access(file);
        const ext = path.extname(file);
        const contentType = ext === ".js" ? "text/javascript" : ext === ".css" ? "text/css" : ext === ".svg" ? "image/svg+xml" : "text/html";
        res.writeHead(200, { "content-type": `${contentType}; charset=utf-8` });
        return createReadStream(file).pipe(res);
      } catch {
        try {
          const html = await readFile(path.join(webRoot, "index.html"));
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          return res.end(html);
        } catch {
          return sendJson(res, 404, { error: "网页尚未构建，请运行 npm run dev 或 npm run build" });
        }
      }
    }
    return sendJson(res, 404, { error: "接口不存在" });
  } catch (error) {
    console.error(error);
    return sendJson(res, 500, { error: error instanceof Error ? error.message : "未知错误" });
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`苏晚 Life OS 已启动：http://localhost:${port}`);
});
