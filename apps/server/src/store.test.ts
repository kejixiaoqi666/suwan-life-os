import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { LifeStore } from "./store.js";
import type { LifeTransaction } from "./storage.js";
import type { LifeEvent, LifeState, Memory } from "./types.js";

async function withTempStore(
  run: (store: LifeStore, directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(tmpdir(), "suwan-store-test-"));
  try {
    const store = new LifeStore(directory);
    await store.init();
    await run(store, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("concurrent updates are serialized without lost increments", async () => {
  await withTempStore(async (store, directory) => {
    const before = store.get();

    await Promise.all(
      Array.from({ length: 100 }, () =>
        store.update((draft) => {
          draft.economy.balance += 1;
        }),
      ),
    );

    const after = store.get();
    assert.equal(after.economy.balance, before.economy.balance + 100);
    assert.equal(after.lifeMeta.revision, before.lifeMeta.revision + 100);

    const persisted = JSON.parse(
      await readFile(path.join(directory, "life-state.json"), "utf8"),
    ) as LifeState;
    assert.equal(persisted.economy.balance, after.economy.balance);
    assert.equal(persisted.lifeMeta.revision, after.lifeMeta.revision);
  });
});

test("corrupt state is preserved and init refuses to replace it with a blank identity", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "suwan-corrupt-test-"));
  const statePath = path.join(directory, "life-state.json");
  const corruptContent = '{"identity":{"name":"原来的苏晚"';
  try {
    await writeFile(statePath, corruptContent, "utf8");
    const store = new LifeStore(directory);

    await assert.rejects(
      store.init(),
      /状态文件无法读取.*拒绝用空白人格覆盖原数据/,
    );

    const files = await readdir(directory);
    assert.deepEqual(files, ["life-state.json"]);
    assert.equal(await readFile(statePath, "utf8"), corruptContent);

    const restarted = new LifeStore(directory);
    await assert.rejects(
      restarted.init(),
      /状态文件无法读取.*拒绝用空白人格覆盖原数据/,
    );
    assert.equal(await readFile(statePath, "utf8"), corruptContent);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("memory startup reads newest revisions backwards without loading whole files", async () => {
  await withTempStore(async (store, directory) => {
    const base = store.get().memories[0];
    const old = { ...base, id: "large-fact", content: "旧版本" };
    const latest = {
      ...old,
      content: `最终蓝莓事实${"长".repeat(300_000)}`,
    };
    await writeFile(
      path.join(directory, "memories-2026-07.jsonl"),
      `${JSON.stringify(old)}\n${JSON.stringify(latest)}\n`,
      "utf8",
    );

    const restarted = new LifeStore(directory);
    await restarted.init();
    const result = await restarted.searchMemories("最终蓝莓事实", 1);

    assert.equal(result[0]?.memory.id, "large-fact");
    assert.match(result[0]?.memory.content ?? "", /^最终蓝莓事实/);
  });
});

test("one command commits state, event, memory, receipt and outbox once", async () => {
  await withTempStore(async (store, directory) => {
    const before = store.get();
    let applied = 0;
    const event: LifeEvent = {
      id: "event-atomic-1",
      type: "conversation",
      summary: "一段测试对话",
      at: new Date().toISOString(),
      simulatedAt: before.simulatedAt,
    };
    const memory: Memory = {
      id: "memory-atomic-1",
      layer: "fact",
      content: "用户喜欢蓝莓",
      importance: 0.8,
      confidence: 0.9,
      createdAt: new Date().toISOString(),
      tags: ["用户", "偏好"],
      source: "conversation",
      sensitivity: "private",
      status: "active",
      factKey: "user.preference.food",
    };
    const operation = {
      id: "chat:test-atomic-1",
      kind: "chat" as const,
      requestHash: "a".repeat(64),
      apply(transaction: LifeTransaction) {
        applied += 1;
        transaction.state.economy.balance += 10;
        transaction.addEvents(event);
        transaction.mergeMemories(memory);
        transaction.enqueue(
          {
            topic: "state.changed",
            payload: { revision: before.lifeMeta.revision + 1 },
          },
          {
            topic: "event.created",
            payload: { event },
          },
        );
        return { reply: "记住了" };
      },
    };

    const first = await store.transact(operation);
    const preflight = await store.findOperation<{ reply: string }>(
      operation.id,
      operation.requestHash,
    );
    const replay = await store.transact(operation);
    await assert.rejects(
      store.transact({ ...operation, requestHash: "b".repeat(64) }),
      /相同幂等键已经用于不同请求/,
    );

    assert.equal(applied, 1);
    assert.equal(first.duplicate, false);
    assert.equal(preflight?.duplicate, true);
    assert.deepEqual(preflight?.result, { reply: "记住了" });
    assert.equal(replay.duplicate, true);
    assert.deepEqual(replay.result, { reply: "记住了" });
    assert.equal(store.get().economy.balance, before.economy.balance + 10);
    assert.equal(store.get().lifeMeta.revision, before.lifeMeta.revision + 1);
    assert.equal(
      (await store.searchMemories("蓝莓", 3))[0]?.memory.id,
      memory.id,
    );
    assert.equal(
      (await store.recentEvents(10)).filter((item) => item.id === event.id)
        .length,
      1,
    );

    const claimed = await store.claimOutbox("worker-a", 10, 30_000);
    assert.equal(claimed.length, 2);
    await store.ackOutbox(
      "worker-a",
      claimed.map((item) => item.id),
    );
    await store.close();

    const restarted = new LifeStore(directory);
    await restarted.init();
    assert.equal(
      (await restarted.claimOutbox("worker-b", 10, 30_000)).length,
      0,
    );
    const replayAfterRestart = await restarted.transact(operation);
    assert.equal(replayAfterRestart.duplicate, true);
    assert.equal(applied, 1);
  });
});
