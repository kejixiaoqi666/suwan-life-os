import { mkdir, readFile, rename, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultState } from "./default-state.js";
import type { LifeEvent, LifeState } from "./types.js";

export class LifeStore {
  private state: LifeState = createDefaultState();
  private readonly statePath: string;
  private readonly eventPath: string;

  constructor(dataDir = process.env.DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../data")) {
    this.statePath = path.join(dataDir, "life-state.json");
    this.eventPath = path.join(dataDir, "events.jsonl");
  }

  async init() {
    await mkdir(path.dirname(this.statePath), { recursive: true });
    try {
      this.state = JSON.parse(await readFile(this.statePath, "utf8")) as LifeState;
    } catch {
      await this.save();
    }
  }

  get(): LifeState {
    return structuredClone(this.state);
  }

  async update(mutator: (draft: LifeState) => void): Promise<LifeState> {
    const draft = structuredClone(this.state);
    mutator(draft);
    draft.lastUpdatedAt = new Date().toISOString();
    this.state = draft;
    await this.save();
    return this.get();
  }

  async addEvent(event: LifeEvent) {
    await appendFile(this.eventPath, `${JSON.stringify(event)}\n`, "utf8");
  }

  async recentEvents(limit = 30): Promise<LifeEvent[]> {
    try {
      const lines = (await readFile(this.eventPath, "utf8")).trim().split("\n").filter(Boolean);
      return lines.slice(-Math.min(Math.max(limit, 1), 200)).reverse().map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  }

  private async save() {
    const temp = `${this.statePath}.tmp`;
    await writeFile(temp, JSON.stringify(this.state, null, 2), "utf8");
    await rename(temp, this.statePath);
  }
}
