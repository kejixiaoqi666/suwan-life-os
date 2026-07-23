import type { LifeEvent, LifeState } from "./types.js";

export function toPublicState(state: LifeState) {
  const { memories, approvals, viewMode: _viewMode, ...safe } = state;
  const { lastRealTickAt: _lastRealTickAt, ...publicLifeMeta } = state.lifeMeta;
  return {
    ...safe,
    lifeMeta: publicLifeMeta,
    memorySummary: {
      total: state.lifeMeta.totalMemories,
      activeWorkingSet: memories.filter((memory) => memory.status === "active")
        .length,
      lastReflectionDate: state.lifeMeta.lastReflectionDate ?? null,
    },
    approvalSummary: {
      pending: approvals.filter((approval) => approval.status === "pending")
        .length,
    },
  };
}

export type PublicLifeState = ReturnType<typeof toPublicState>;

export function toPublicEvent(event: LifeEvent): LifeEvent {
  if (event.type !== "conversation") return event;
  return {
    ...event,
    summary: "苏晚刚刚完成了一段私人对话。",
  };
}
