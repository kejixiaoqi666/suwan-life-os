import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultState } from "./default-state.js";
import { replyTo } from "./dialogue.js";
import type { RetrievedMemory } from "./memory.js";

test("local dialogue acknowledges a memory request and recalls the fact later", async () => {
  const state = createDefaultState();
  const previous = {
    endpoint: process.env.LLM_BASE_URL,
    key: process.env.LLM_API_KEY,
    model: process.env.LLM_MODEL,
  };
  delete process.env.LLM_BASE_URL;
  delete process.env.LLM_API_KEY;
  delete process.env.LLM_MODEL;
  try {
    const acknowledgement = await replyTo("请记住我喜欢蓝莓", state, []);
    assert.match(acknowledgement.reply, /长期记忆/);

    const relevant: RetrievedMemory[] = [
      {
        memory: {
          id: "blueberry",
          layer: "fact",
          content: "用户喜欢蓝莓",
          importance: 0.8,
          confidence: 0.9,
          createdAt: state.simulatedAt,
          tags: ["喜欢", "蓝莓"],
          source: "conversation",
          sensitivity: "private",
          status: "active",
          factKey: "user.preference:蓝莓",
        },
        score: 0.9,
      },
    ];
    const recalled = await replyTo("你还记得我喜欢什么吗？", state, relevant);
    assert.match(recalled.reply, /用户喜欢蓝莓/);
    assert.deepEqual(recalled.recalledMemoryIds, ["blueberry"]);
  } finally {
    restore("LLM_BASE_URL", previous.endpoint);
    restore("LLM_API_KEY", previous.key);
    restore("LLM_MODEL", previous.model);
  }
});

function restore(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
