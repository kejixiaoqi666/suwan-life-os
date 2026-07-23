import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultState } from "./default-state.js";
import {
  createLettaAdapterFromEnvironment,
  LettaAdapter,
} from "./letta-client.js";

test("Letta stays disabled until both base URL and agent id are configured", () => {
  const adapter = createLettaAdapterFromEnvironment(
    { LETTA_BASE_URL: "https://letta.example" },
    async () => new Response("unexpected"),
  );
  assert.equal(adapter.configured, false);
  assert.equal(adapter.queryEnabled, false);
});

test("Letta archival search maps remote passages without leaking credentials", async () => {
  const calls: Array<{ url: string; authorization?: string }> = [];
  const adapter = new LettaAdapter(
    {
      baseUrl: "https://letta.example/",
      agentId: "agent-test",
      apiKey: "synthetic-key",
      queryEnabled: true,
    },
    async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        authorization: headers.get("authorization") ?? undefined,
      });
      return Response.json({
        results: [
          {
            id: "passage-one",
            content: "用户喜欢蓝莓蛋糕。",
            score: 0.91,
            created_at: "2026-07-23T04:00:00.000Z",
          },
        ],
      });
    },
  );

  const result = await adapter.searchArchive("蓝莓", 5);
  assert.equal(result.length, 1);
  assert.equal(result[0]?.memory.id, "letta:passage-one");
  assert.equal(result[0]?.score, 0.91);
  assert.match(calls[0]?.url ?? "", /archival-memory\/search\?/);
  assert.equal(calls[0]?.authorization, "Bearer synthetic-key");
});

test("Letta core sync excludes private facts unless explicitly enabled", async () => {
  const bodies: string[] = [];
  const adapter = new LettaAdapter(
    {
      baseUrl: "https://letta.example",
      agentId: "agent-test",
      syncPrivate: false,
    },
    async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return Response.json({ ok: true });
    },
  );
  const state = createDefaultState();
  state.memories.push({
    id: "private-fact",
    layer: "fact",
    factKey: "user.preference:blueberry",
    content: "用户喜欢蓝莓蛋糕。",
    importance: 0.8,
    confidence: 1,
    createdAt: state.simulatedAt,
    tags: ["事实"],
    source: "conversation",
    sensitivity: "private",
    status: "active",
  });

  const result = await adapter.syncCoreState(state);
  assert.equal(result.connected, true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies.join("\n").includes("蓝莓蛋糕"), false);
  assert.match(bodies.join("\n"), /私密事实未授权/);
});

test("private archival push is denied by default", async () => {
  const adapter = new LettaAdapter(
    {
      baseUrl: "https://letta.example",
      agentId: "agent-test",
    },
    async () => Response.json({ ok: true }),
  );
  await assert.rejects(
    adapter.pushArchive({
      id: "private-memory",
      layer: "event",
      content: "私密内容",
      importance: 0.5,
      confidence: 1,
      createdAt: "2026-07-23T04:00:00.000Z",
      tags: [],
      source: "conversation",
      sensitivity: "private",
      status: "active",
    }),
    /未授权/,
  );
});
