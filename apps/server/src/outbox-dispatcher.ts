import { randomUUID } from "node:crypto";
import type { LifeStorage, OutboxItem } from "./storage.js";

export interface OutboxDispatcher {
  wake(): void;
  stop(): Promise<void>;
}

export function startOutboxDispatcher(
  storage: LifeStorage,
  publish: (item: OutboxItem) => Promise<void>,
): OutboxDispatcher {
  const workerId = `sse-${process.pid}-${randomUUID()}`;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  let consecutiveDrainFailures = 0;

  const schedule = (delay: number) => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void drain();
    }, delay);
    timer.unref();
  };

  const drain = async () => {
    if (stopped || running) return running;
    running = (async () => {
      try {
        while (!stopped) {
          const items = await storage.claimOutbox(workerId, 50, 30_000);
          if (!items.length) break;
          for (const item of items) {
            try {
              await publish(item);
              await storage.ackOutbox(workerId, [item.id]);
            } catch (error) {
              const delay = Math.min(60_000, 500 * 2 ** item.attempts);
              await storage.retryOutbox(
                workerId,
                item.id,
                error instanceof Error ? error.message : "投递失败",
                new Date(Date.now() + delay),
              );
            }
          }
        }
        consecutiveDrainFailures = 0;
      } catch (error) {
        consecutiveDrainFailures += 1;
        console.error("outbox drain failed", {
          name: error instanceof Error ? error.name : "UnknownError",
          message: error instanceof Error ? error.message : "unknown",
        });
      } finally {
        running = undefined;
        const retryDelay = Math.min(
          60_000,
          1_000 * 2 ** Math.min(consecutiveDrainFailures, 6),
        );
        schedule(retryDelay);
      }
    })();
    return running;
  };

  schedule(0);
  return {
    wake() {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      schedule(0);
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await running;
    },
  };
}
