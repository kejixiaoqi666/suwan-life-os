import { Pool } from "pg";
import { loadPostgresPoolConfig } from "./postgres-config.js";
import { PostgresLifeStore } from "./postgres-store.js";
import { LifeStore } from "./store.js";
import type { LifeStorage } from "./storage.js";

export async function createLifeStorage(): Promise<LifeStorage> {
  const driver = (process.env.STORAGE_DRIVER || "file").trim().toLowerCase();
  if (
    driver === "file" &&
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_UNSAFE_FILE_STORAGE !== "true"
  )
    throw new Error(
      "生产环境拒绝使用非崩溃原子的文件存储；请配置 PostgreSQL，或显式设置 ALLOW_UNSAFE_FILE_STORAGE=true 接受风险",
    );
  let storage: LifeStorage;
  if (driver === "file") storage = new LifeStore();
  else if (driver === "postgres") {
    const pool = new Pool(await loadPostgresPoolConfig());
    pool.on("error", (error) => {
      console.error("postgres idle connection failed", {
        name: error.name,
        code: (error as NodeJS.ErrnoException).code,
      });
    });
    storage = new PostgresLifeStore(pool);
  } else {
    throw new Error(`未知 STORAGE_DRIVER：${driver}`);
  }
  try {
    await storage.init();
    return storage;
  } catch (error) {
    try {
      await storage.close();
    } catch {
      // Preserve the startup error; cleanup failure is secondary here.
    }
    throw error;
  }
}
