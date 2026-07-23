import { randomUUID } from "node:crypto";
import type { ActivityName, LifeEvent, LifeState, Needs } from "./types.js";

type ScheduleItem = {
  start: number;
  activity: ActivityName;
  location: string;
  label: string;
};

const schedule: ScheduleItem[] = [
  { start: 0, activity: "sleeping", location: "卧室", label: "睡眠" },
  { start: 7, activity: "waking", location: "卧室", label: "醒来和洗漱" },
  { start: 7.5, activity: "breakfast", location: "厨房", label: "早餐" },
  { start: 8.5, activity: "commuting", location: "地铁", label: "通勤" },
  { start: 9.5, activity: "working", location: "工作室", label: "专注工作" },
  { start: 12, activity: "lunch", location: "街角餐厅", label: "午餐" },
  { start: 13, activity: "working", location: "工作室", label: "继续工作" },
  { start: 18, activity: "walking", location: "海边步道", label: "散步" },
  {
    start: 19,
    activity: "socializing",
    location: "社区咖啡馆",
    label: "朋友见面",
  },
  { start: 21, activity: "creating", location: "书房", label: "个人创作" },
  {
    start: 23,
    activity: "relaxing",
    location: "客厅",
    label: "放松和准备睡觉",
  },
];

const clamp = (value: number) =>
  Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;

export function activityFor(date: Date): ScheduleItem {
  // 生活地点属于临海市（中国时区）；服务器部署在哪个时区都不应改变她的日程。
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hourValue = Number(
    parts.find((part) => part.type === "hour")?.value ?? 0,
  );
  const minuteValue = Number(
    parts.find((part) => part.type === "minute")?.value ?? 0,
  );
  const hour = hourValue + minuteValue / 60;
  return (
    [...schedule].reverse().find((item) => hour >= item.start) ?? schedule[0]
  );
}

export function evolveNeeds(
  needs: Needs,
  activity: ActivityName,
  minutes: number,
): Needs {
  const factor = minutes / 60;
  const sleeping = activity === "sleeping";
  const eating = activity === "breakfast" || activity === "lunch";
  const social = activity === "socializing";
  const restorative =
    activity === "walking" ||
    activity === "relaxing" ||
    activity === "creating";
  return {
    energy: clamp(needs.energy + (sleeping ? 14 : -2.4) * factor),
    hunger: clamp(needs.hunger + (eating ? 34 : -4.2) * factor),
    mood: clamp(
      needs.mood +
        (restorative ? 2.8 : needs.energy < 25 ? -3 : -0.15) * factor,
    ),
    social: clamp(needs.social + (social ? 12 : -1.2) * factor),
    health: clamp(
      needs.health +
        (sleeping || activity === "walking" ? 0.8 : -0.08) * factor,
    ),
  };
}

export function simulateTick(
  state: LifeState,
  realSeconds = 15,
): { state: LifeState; event?: LifeEvent } {
  if (state.paused) return { state: structuredClone(state) };
  const next = structuredClone(state);
  const simulatedMinutes = (realSeconds * next.speed) / 60;
  const nextDate = new Date(
    new Date(next.simulatedAt).getTime() + simulatedMinutes * 60_000,
  );
  const item = activityFor(nextDate);
  const changed =
    item.activity !== next.activity || item.location !== next.location;
  next.simulatedAt = nextDate.toISOString();
  next.needs = evolveNeeds(next.needs, item.activity, simulatedMinutes);
  next.activity = item.activity;
  next.location = item.location;
  next.lastUpdatedAt = new Date().toISOString();
  return {
    state: next,
    event: changed
      ? {
          id: randomUUID(),
          type: "activity",
          summary: `苏晚开始${item.label}，现在位于${item.location}。`,
          at: new Date().toISOString(),
          simulatedAt: next.simulatedAt,
        }
      : undefined,
  };
}
