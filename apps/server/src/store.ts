import {
  appendFile,
  mkdir,
  open as openFile,
  readdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultState } from "./default-state.js";
import { migrateState } from "./migration.js";
import { retrieveMemories, type RetrievedMemory } from "./memory.js";
import {
  assertOperationId,
  assertRequestHash,
  type CommitResult,
  IdempotencyConflictError,
  sanitizeOutboxError,
  type LifeOperation,
  type LifeStorage,
  type MemoryListOptions,
  type OutboxItem,
} from "./storage.js";
import type { LifeEvent, LifeState, Memory } from "./types.js";

const MEMORY_CACHE_LIMIT = 50_000;
const WORKING_MEMORY_LIMIT = 200;
const TAIL_READ_BYTES = 512 * 1024;
const RECEIPT_CACHE_LIMIT = 50_000;

interface FileReceipt {
  operationId: string;
  requestHash: string;
  result: unknown;
  revision: number;
  committedAt: string;
}

interface StoredOutboxItem extends OutboxItem {
  deliveredAt?: string;
  lastError?: string;
}

const monthKey = (date: string) => {
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime())
    ? new Date().toISOString().slice(0, 7)
    : parsed.toISOString().slice(0, 7);
};

export class LifeStore implements LifeStorage {
  private state: LifeState = createDefaultState();
  private memoryBank: Memory[] = [];
  private readonly receipts = new Map<string, FileReceipt>();
  private readonly outbox = new Map<string, StoredOutboxItem>();
  private readonly dataDir: string;
  private readonly statePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    dataDir = process.env.DATA_DIR ||
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../../data",
      ),
  ) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, "life-state.json");
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });
    try {
      this.state = migrateState(
        JSON.parse(await readFile(this.statePath, "utf8")),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.state = createDefaultState();
        await this.saveState(this.state);
      } else
        throw new Error(
          `状态文件无法读取，原文件保持不动，拒绝用空白人格覆盖原数据：${path.basename(this.statePath)}`,
          { cause: error },
        );
    }
    await this.loadMemoryBank();
    await this.loadReceipts();
    await this.loadOutbox();
    if (!this.memoryBank.length && this.state.memories.length) {
      await this.appendMemories(this.state.memories);
      this.memoryBank = [...this.state.memories];
    }
    this.syncWorkingMemory();
    await this.saveState(this.state);
  }

  async close() {
    await this.writeChain;
  }

  async readState(): Promise<LifeState> {
    return this.get();
  }

  get(): LifeState {
    return structuredClone(this.state);
  }

  async findOperation<T>(
    id: string,
    requestHashValue: string,
  ): Promise<CommitResult<T> | undefined> {
    const operationId = assertOperationId(id);
    const requestHash = assertRequestHash(requestHashValue);
    return this.enqueue(async () => {
      const receipt = this.receipts.get(operationId);
      if (!receipt) return undefined;
      if (receipt.requestHash !== requestHash)
        throw new IdempotencyConflictError();
      return {
        result: structuredClone(receipt.result) as T,
        state: this.get(),
        revision: receipt.revision,
        duplicate: true,
        events: [],
        memories: [],
      };
    });
  }

  async transact<T>(operation: LifeOperation<T>): Promise<CommitResult<T>> {
    const operationId = assertOperationId(operation.id);
    const requestHash = assertRequestHash(operation.requestHash);
    return this.enqueue(async () => {
      const previous = this.receipts.get(operationId);
      if (previous) {
        if (previous.requestHash !== requestHash)
          throw new IdempotencyConflictError();
        return {
          result: structuredClone(previous.result) as T,
          state: this.get(),
          revision: previous.revision,
          duplicate: true,
          events: [],
          memories: [],
        };
      }

      const draft = structuredClone(this.state);
      const events: LifeEvent[] = [];
      const proposedMemories: Memory[] = [];
      const proposedOutbox: Array<{
        topic: "state.changed" | "event.created";
        payload: Record<string, unknown>;
      }> = [];
      let noChange = false;
      const result = operation.apply({
        state: draft,
        addEvents: (...items) => events.push(...structuredClone(items)),
        mergeMemories: (...items) =>
          proposedMemories.push(...structuredClone(items)),
        enqueue: (...items) => proposedOutbox.push(...structuredClone(items)),
        noChange: () => {
          noChange = true;
        },
      });

      const merge = this.mergeMemoryBank(proposedMemories);
      if (merge.records.length) {
        draft.lifeMeta.totalMemories += merge.accepted.length;
        draft.memories = merge.bank
          .filter((memory) => memory.status === "active")
          .slice(-WORKING_MEMORY_LIMIT);
        draft.lifeMeta.totalMemories = Math.max(
          draft.lifeMeta.totalMemories,
          merge.bank.length,
        );
      }

      const changed =
        !noChange ||
        events.length > 0 ||
        merge.records.length > 0 ||
        proposedOutbox.length > 0;
      if (changed) {
        draft.version = 3;
        draft.lifeMeta.revision = this.state.lifeMeta.revision + 1;
        draft.lastUpdatedAt = new Date().toISOString();
        await this.saveState(draft);
        for (const event of events) await this.appendEvent(event);
        if (merge.records.length) await this.appendMemories(merge.records);
        this.state = draft;
        this.memoryBank = merge.bank.slice(-MEMORY_CACHE_LIMIT);
      }

      const outboxRecords: StoredOutboxItem[] = proposedOutbox.map(
        (message, ordinal) => ({
          ...message,
          id: randomUUID(),
          operationId,
          ordinal,
          attempts: 0,
          availableAt: new Date().toISOString(),
        }),
      );
      for (const item of outboxRecords) {
        this.outbox.set(item.id, item);
        await this.appendOutbox(item);
      }

      const receipt: FileReceipt = {
        operationId,
        requestHash,
        result: structuredClone(result),
        revision: changed
          ? draft.lifeMeta.revision
          : this.state.lifeMeta.revision,
        committedAt: new Date().toISOString(),
      };
      this.receipts.set(operationId, receipt);
      await appendFile(
        path.join(this.dataDir, "operations.jsonl"),
        `${JSON.stringify(receipt)}\n`,
        "utf8",
      );
      this.trimReceipts();

      return {
        result,
        state: this.get(),
        revision: receipt.revision,
        duplicate: false,
        events,
        memories: merge.accepted,
      };
    });
  }

  async update(
    mutator: (draft: LifeState) => void | false,
  ): Promise<LifeState> {
    return this.enqueue(async () => {
      const draft = structuredClone(this.state);
      const shouldCommit = mutator(draft);
      if (shouldCommit === false) return this.get();
      draft.version = 3;
      draft.lifeMeta.revision += 1;
      draft.lastUpdatedAt = new Date().toISOString();
      await this.saveState(draft);
      this.state = draft;
      return this.get();
    });
  }

  async addEvent(event: LifeEvent) {
    await this.enqueue(async () => {
      const eventPath = path.join(
        this.dataDir,
        `events-${monthKey(event.simulatedAt)}.jsonl`,
      );
      await appendFile(eventPath, `${JSON.stringify(event)}\n`, "utf8");
    });
  }

  async addMemories(memories: Memory[]): Promise<Memory[]> {
    if (!memories.length) return [];
    return this.enqueue(async () => {
      const nextBank = structuredClone(this.memoryBank);
      const replace = (memory: Memory) => {
        const index = nextBank.findIndex((item) => item.id === memory.id);
        if (index >= 0) nextBank[index] = memory;
        else nextBank.push(memory);
      };
      const accepted: Memory[] = [];
      const revisions: Memory[] = [];
      for (const original of memories) {
        const next = structuredClone(original);
        if (next.factKey) {
          const previous = [...nextBank]
            .reverse()
            .find(
              (memory) =>
                memory.status === "active" && memory.factKey === next.factKey,
            );
          if (previous?.content === next.content) {
            const updated = {
              ...previous,
              confidence: Math.min(1, previous.confidence + 0.08),
            };
            replace(updated);
            revisions.push(updated);
            continue;
          }
          if (previous) {
            const superseded = { ...previous, status: "superseded" as const };
            next.supersedesId = previous.id;
            replace(superseded);
            revisions.push(superseded);
          }
        }
        replace(next);
        accepted.push(next);
      }
      await this.appendMemories([...revisions, ...accepted]);
      this.memoryBank = nextBank.slice(-MEMORY_CACHE_LIMIT);
      const nextState = structuredClone(this.state);
      nextState.lifeMeta.totalMemories += accepted.length;
      nextState.memories = this.memoryBank
        .filter((memory) => memory.status === "active")
        .slice(-WORKING_MEMORY_LIMIT);
      nextState.lifeMeta.totalMemories = Math.max(
        nextState.lifeMeta.totalMemories,
        this.memoryBank.length,
      );
      nextState.lifeMeta.revision += 1;
      nextState.lastUpdatedAt = new Date().toISOString();
      await this.saveState(nextState);
      this.state = nextState;
      return accepted;
    });
  }

  async searchMemories(query: string, limit = 8): Promise<RetrievedMemory[]> {
    const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 8;
    return retrieveMemories(
      query,
      this.memoryBank,
      new Date(),
      Math.min(Math.max(safeLimit, 1), 32),
    );
  }

  async listMemories(options: MemoryListOptions = {}): Promise<Memory[]> {
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 200);
    return structuredClone(
      this.memoryBank
        .filter(
          (memory) =>
            (!options.layer || memory.layer === options.layer) &&
            (!options.status || memory.status === options.status) &&
            (!options.sensitivity ||
              memory.sensitivity === options.sensitivity),
        )
        .sort(
          (left, right) =>
            right.createdAt.localeCompare(left.createdAt) ||
            right.id.localeCompare(left.id),
        )
        .slice(0, limit),
    );
  }

  async getMemory(id: string): Promise<Memory | undefined> {
    const memory = this.memoryBank.find((item) => item.id === id);
    return memory ? structuredClone(memory) : undefined;
  }

  async claimOutbox(
    workerId: string,
    limit: number,
    leaseMs: number,
  ): Promise<OutboxItem[]> {
    return this.enqueue(async () => {
      const now = Date.now();
      const bounded = Math.min(Math.max(Math.floor(limit), 1), 100);
      const claimed: StoredOutboxItem[] = [];
      for (const item of this.outbox.values()) {
        if (claimed.length >= bounded) break;
        if (item.deliveredAt || Date.parse(item.availableAt) > now) continue;
        if (item.leaseUntil && Date.parse(item.leaseUntil) > now) continue;
        const next = {
          ...item,
          attempts: item.attempts + 1,
          leaseOwner: workerId,
          leaseUntil: new Date(now + leaseMs).toISOString(),
        };
        this.outbox.set(next.id, next);
        await this.appendOutbox(next);
        claimed.push(next);
      }
      return structuredClone(claimed);
    });
  }

  async ackOutbox(workerId: string, ids: string[]): Promise<void> {
    await this.enqueue(async () => {
      for (const id of ids) {
        const item = this.outbox.get(id);
        if (!item || item.leaseOwner !== workerId || item.deliveredAt) continue;
        const next = {
          ...item,
          deliveredAt: new Date().toISOString(),
          leaseOwner: undefined,
          leaseUntil: undefined,
        };
        this.outbox.set(id, next);
        await this.appendOutbox(next);
      }
    });
  }

  async retryOutbox(
    workerId: string,
    id: string,
    error: string,
    retryAt: Date,
  ): Promise<void> {
    await this.enqueue(async () => {
      const item = this.outbox.get(id);
      if (!item || item.leaseOwner !== workerId || item.deliveredAt) return;
      const next = {
        ...item,
        availableAt: retryAt.toISOString(),
        leaseOwner: undefined,
        leaseUntil: undefined,
        lastError: sanitizeOutboxError(error),
      };
      this.outbox.set(id, next);
      await this.appendOutbox(next);
    });
  }

  async recentEvents(limit = 30): Promise<LifeEvent[]> {
    const safeLimit = Number.isFinite(limit) ? limit : 30;
    const bounded = Math.min(Math.max(Math.floor(safeLimit), 1), 200);
    const files = (await readdir(this.dataDir))
      .filter((name) => /^events(?:-\d{4}-\d{2})?\.jsonl$/.test(name))
      .sort()
      .reverse();
    const events: LifeEvent[] = [];
    const seen = new Set<string>();
    for (const name of files) {
      const lines = await this.readTail(
        path.join(this.dataDir, name),
        TAIL_READ_BYTES,
      );
      for (const line of lines.reverse()) {
        try {
          const event = JSON.parse(line) as LifeEvent;
          if (!seen.has(event.id)) {
            seen.add(event.id);
            events.push(event);
          }
        } catch {}
        if (events.length >= bounded) return events;
      }
    }
    return events;
  }

  private mergeMemoryBank(memories: Memory[]) {
    const nextBank = structuredClone(this.memoryBank);
    const replace = (memory: Memory) => {
      const index = nextBank.findIndex((item) => item.id === memory.id);
      if (index >= 0) nextBank[index] = memory;
      else nextBank.push(memory);
    };
    const accepted: Memory[] = [];
    const revisions: Memory[] = [];
    for (const original of memories) {
      const next = structuredClone(original);
      if (next.factKey) {
        const previous = [...nextBank]
          .reverse()
          .find(
            (memory) =>
              memory.status === "active" && memory.factKey === next.factKey,
          );
        if (previous?.content === next.content) {
          const updated = {
            ...previous,
            confidence: Math.min(1, previous.confidence + 0.08),
          };
          replace(updated);
          revisions.push(updated);
          continue;
        }
        if (previous) {
          const superseded = { ...previous, status: "superseded" as const };
          next.supersedesId = previous.id;
          replace(superseded);
          revisions.push(superseded);
        }
      }
      replace(next);
      accepted.push(next);
    }
    return {
      bank: nextBank,
      accepted,
      records: [...revisions, ...accepted],
    };
  }

  private async appendEvent(event: LifeEvent) {
    const eventPath = path.join(
      this.dataDir,
      `events-${monthKey(event.simulatedAt)}.jsonl`,
    );
    await appendFile(eventPath, `${JSON.stringify(event)}\n`, "utf8");
  }

  private async appendOutbox(item: StoredOutboxItem) {
    await appendFile(
      path.join(this.dataDir, "outbox.jsonl"),
      `${JSON.stringify(item)}\n`,
      "utf8",
    );
  }

  private async loadReceipts() {
    const file = path.join(this.dataDir, "operations.jsonl");
    const recent: FileReceipt[] = [];
    const seen = new Set<string>();
    try {
      for await (const line of this.readLinesReverse(file)) {
        try {
          const receipt = JSON.parse(line) as FileReceipt;
          if (receipt.operationId && !seen.has(receipt.operationId)) {
            seen.add(receipt.operationId);
            recent.push(receipt);
          }
        } catch {}
        if (recent.length >= RECEIPT_CACHE_LIMIT) break;
      }
      for (const receipt of recent.reverse())
        this.receipts.set(receipt.operationId, receipt);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private async loadOutbox() {
    const file = path.join(this.dataDir, "outbox.jsonl");
    try {
      for await (const line of this.readLinesReverse(file)) {
        try {
          const item = JSON.parse(line) as StoredOutboxItem;
          if (item.id && !this.outbox.has(item.id))
            this.outbox.set(item.id, item);
        } catch {}
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private trimReceipts() {
    while (this.receipts.size > RECEIPT_CACHE_LIMIT) {
      const first = this.receipts.keys().next().value as string | undefined;
      if (!first) break;
      this.receipts.delete(first);
    }
  }

  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task, task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private syncWorkingMemory() {
    this.state.memories = this.memoryBank
      .filter((memory) => memory.status === "active")
      .slice(-WORKING_MEMORY_LIMIT);
    this.state.lifeMeta.totalMemories = Math.max(
      this.state.lifeMeta.totalMemories,
      this.memoryBank.length,
    );
  }

  private async loadMemoryBank() {
    const files = (await readdir(this.dataDir))
      .filter((name) => /^memories-\d{4}-\d{2}\.jsonl$/.test(name))
      .sort()
      .reverse();
    const byId = new Map<string, Memory>();
    for (const name of files) {
      for await (const line of this.readLinesReverse(
        path.join(this.dataDir, name),
      )) {
        try {
          const memory = JSON.parse(line) as Memory;
          if (memory?.id && memory?.content && !byId.has(memory.id))
            byId.set(memory.id, memory);
        } catch (error) {
          console.warn(`忽略损坏的记忆记录：${name}`, error);
        }
        if (byId.size >= MEMORY_CACHE_LIMIT) break;
      }
      if (byId.size >= MEMORY_CACHE_LIMIT) break;
    }
    this.memoryBank = [...byId.values()].reverse();
  }

  private async appendMemories(memories: Memory[]) {
    const groups = new Map<string, Memory[]>();
    for (const memory of memories) {
      const key = monthKey(memory.createdAt);
      groups.set(key, [...(groups.get(key) ?? []), memory]);
    }
    for (const [key, records] of groups) {
      const memoryPath = path.join(this.dataDir, `memories-${key}.jsonl`);
      await appendFile(
        memoryPath,
        `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
        "utf8",
      );
    }
  }

  private async readTail(file: string, maxBytes: number): Promise<string[]> {
    const handle = await openFile(file, "r");
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, maxBytes);
      const offset = size - length;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, offset);
      const lines = buffer.toString("utf8").split("\n").filter(Boolean);
      if (offset > 0) lines.shift();
      return lines;
    } finally {
      await handle.close();
    }
  }

  private async *readLinesReverse(
    file: string,
    chunkSize = 256 * 1024,
  ): AsyncGenerator<string> {
    const handle = await openFile(file, "r");
    try {
      const { size } = await handle.stat();
      let position = size;
      let carry = Buffer.alloc(0);
      while (position > 0) {
        const length = Math.min(chunkSize, position);
        position -= length;
        const chunk = Buffer.allocUnsafe(length);
        await handle.read(chunk, 0, length, position);
        const data = carry.length ? Buffer.concat([chunk, carry]) : chunk;
        let lineEnd = data.length;
        for (let index = data.length - 1; index >= 0; index -= 1) {
          if (data[index] !== 10) continue;
          if (lineEnd > index + 1) {
            const line = data.subarray(index + 1, lineEnd).toString("utf8");
            if (line) yield line;
          }
          lineEnd = index;
        }
        carry = Buffer.from(data.subarray(0, lineEnd));
      }
      if (carry.length) {
        const line = carry.toString("utf8");
        if (line) yield line;
      }
    } finally {
      await handle.close();
    }
  }

  private async saveState(state: LifeState) {
    const temp = `${this.statePath}.tmp`;
    await writeFile(temp, JSON.stringify(state), "utf8");
    await rename(temp, this.statePath);
  }
}
