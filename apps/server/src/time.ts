export const LIFE_TIME_ZONE = "Asia/Shanghai";
export const MAX_REAL_TICK_SLICE_MS = 60 * 60 * 1_000;

export interface RealTickSlice {
  consumedMs: number;
  remainingMs: number;
  checkpoint: string;
  checkpointReset: boolean;
}

export function consumeRealTickSlice(
  previousCheckpoint: string,
  nowMs: number,
  maximumMs = MAX_REAL_TICK_SLICE_MS,
): RealTickSlice {
  const previousMs = Date.parse(previousCheckpoint);
  const safeMaximum = Math.max(1, Math.floor(maximumMs));
  if (!Number.isFinite(nowMs)) throw new Error("当前时间必须是有效毫秒时间戳");
  if (Number.isNaN(previousMs) || previousMs > nowMs) {
    return {
      consumedMs: 0,
      remainingMs: 0,
      checkpoint: new Date(nowMs).toISOString(),
      checkpointReset: true,
    };
  }
  const elapsedMs = Math.max(0, nowMs - previousMs);
  const consumedMs = Math.min(elapsedMs, safeMaximum);
  return {
    consumedMs,
    remainingMs: elapsedMs - consumedMs,
    checkpoint: new Date(previousMs + consumedMs).toISOString(),
    checkpointReset: false,
  };
}

export function shanghaiDateKey(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: LIFE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${value.year}-${value.month}-${value.day}`;
}

export function atShanghaiTime(date: Date, hour: number, minute: number): Date {
  const hourText = String(hour).padStart(2, "0");
  const minuteText = String(minute).padStart(2, "0");
  return new Date(
    `${shanghaiDateKey(date)}T${hourText}:${minuteText}:00+08:00`,
  );
}
