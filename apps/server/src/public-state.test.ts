import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultState } from "./default-state.js";
import { toPublicEvent, toPublicState } from "./public-state.js";

test("public state omits private memories, approvals, and server-side view mode", () => {
  const state = createDefaultState();
  state.memories[0].content = "这是一段不应下发到浏览器的私密记忆";
  state.approvals.push({
    id: "approval-1",
    capability: "calendar.write",
    action: "创建日程",
    reason: "测试",
    risk: "medium",
    status: "pending",
    createdAt: new Date().toISOString(),
  });
  state.lifeMeta.totalMemories = 42;
  const result = toPublicState(state);
  const serialized = JSON.stringify(result);

  assert.equal("memories" in result, false);
  assert.equal("approvals" in result, false);
  assert.equal("viewMode" in result, false);
  assert.equal("lastRealTickAt" in result.lifeMeta, false);
  assert.equal(serialized.includes("不应下发到浏览器"), false);
  assert.equal(serialized.includes("calendar.write"), false);
  assert.deepEqual(result.memorySummary, {
    total: 42,
    activeWorkingSet: 1,
    lastReflectionDate: null,
  });
  assert.deepEqual(result.approvalSummary, { pending: 1 });
});

test("public conversation events never expose the private summary", () => {
  const event = toPublicEvent({
    id: "conversation-1",
    type: "conversation",
    summary: "用户说出了不应公开的私人内容",
    at: new Date().toISOString(),
    simulatedAt: new Date().toISOString(),
  });

  assert.equal(event.summary, "苏晚刚刚完成了一段私人对话。");
  assert.equal(event.summary.includes("不应公开"), false);
});
