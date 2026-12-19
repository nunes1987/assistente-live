import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface LiveStartStore {
  get(): number | null;
  set(value: unknown): void;
  clear(): void;
}

const MAX_AGE_MS = 48 * 60 * 60 * 1000;

function parseStart(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

export function createLiveStart(filePath: string, now: () => number = Date.now): LiveStartStore {
  let startedAt: number | null = null;

  function load(): number | null {
    try {
      if (!existsSync(filePath)) return null;
      const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
      const parsed = parseStart((raw as Record<string, unknown>).startedAt);
      if (parsed === null) return null;
      if (now() - parsed > MAX_AGE_MS) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  startedAt = load();

  function persist(value: number): void {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify({ startedAt: new Date(value).toISOString() }, null, 2) + "\n", "utf8");
  }

  function get(): number | null {
    if (startedAt !== null && now() - startedAt > MAX_AGE_MS) return null;
    return startedAt;
  }

  function set(value: unknown): void {
    const parsed = parseStart(value);
    if (parsed === null) return;
    startedAt = parsed;
    try {
      persist(parsed);
    } catch {
      // persistence failure must not take down the live tracking
    }
  }

  function clear(): void {
    startedAt = null;
    try {
      rmSync(filePath, { force: true });
    } catch {
      // ignore cleanup failure
    }
  }

  return { get, set, clear };
}

export function formatUptime(startMs: number, nowMs: number): string {
  const total = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":");
}
