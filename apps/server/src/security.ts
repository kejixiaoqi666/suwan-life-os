import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export function isOwnerAuthorized(
  req: IncomingMessage,
  configuredToken = process.env.OWNER_TOKEN,
): boolean {
  if (!configuredToken) return true;
  return isBearerAuthorized(req, configuredToken);
}

export function isBearerAuthorized(
  req: IncomingMessage,
  configuredToken: string | undefined,
): boolean {
  if (!configuredToken) return false;
  const header = req.headers.authorization;
  const supplied = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const expectedBuffer = Buffer.from(configuredToken);
  const suppliedBuffer = Buffer.from(supplied);
  return (
    suppliedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(suppliedBuffer, expectedBuffer)
  );
}

export function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const allowed = new Set(
    [
      process.env.WEB_ORIGIN,
      `http://${req.headers.host}`,
      `https://${req.headers.host}`,
    ].filter((value): value is string => Boolean(value)),
  );
  return allowed.has(origin);
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const threshold = now - this.windowMs;
    const recent = (this.buckets.get(key) ?? []).filter(
      (timestamp) => timestamp > threshold,
    );
    if (recent.length >= this.limit) {
      this.buckets.set(key, recent);
      return false;
    }
    recent.push(now);
    this.buckets.set(key, recent);
    if (this.buckets.size > 10_000) {
      for (const [bucketKey, values] of this.buckets) {
        if (!values.some((timestamp) => timestamp > threshold))
          this.buckets.delete(bucketKey);
      }
    }
    return true;
  }
}
