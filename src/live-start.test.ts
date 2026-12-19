import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveStart, formatUptime } from "./live-start.ts";

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-start-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const HOUR = 60 * 60 * 1000;

test("formatUptime returns HH:MM:SS and clamps negative to zero", () => {
  assert.equal(formatUptime(0, 0), "00:00:00");
  assert.equal(formatUptime(0, 3723000), "01:02:03");
  assert.equal(formatUptime(1000, 0), "00:00:00");
  assert.equal(formatUptime(0, 360000000 + 1000), "100:00:01");
});

test("set, get and clear with ISO string from Twitch and epoch number", () => {
  withTempDir((dir) => {
    const file = join(dir, "anotacoes", ".inicio-live.json");
    let now = Date.parse("2026-12-19T12:00:00Z");
    const store = createLiveStart(file, () => now);
    assert.equal(store.get(), null);
    store.set("2026-12-19T11:00:00Z");
    assert.equal(store.get(), Date.parse("2026-12-19T11:00:00Z"));
    assert.ok(existsSync(file), "deve criar a pasta e o arquivo de persistencia");
    assert.ok(readFileSync(file, "utf8").includes("2026-12-19T11:00:00.000Z"));
    store.set("2026-12-19T11:30:00Z");
    assert.equal(store.get(), Date.parse("2026-12-19T11:30:00Z"));
    store.clear();
    assert.equal(store.get(), null);
    assert.equal(existsSync(file), false);
  });
});

test("invalid values are ignored and never overwrite a valid start", () => {
  withTempDir((dir) => {
    const file = join(dir, ".inicio-live.json");
    const start = Date.parse("2026-12-19T11:00:00Z");
    const store = createLiveStart(file, () => start + HOUR);
    store.set("2026-12-19T11:00:00Z");
    for (const bad of [undefined, null, "", "não é data", Number.NaN, Infinity, {}, []]) {
      store.set(bad);
    }
    assert.equal(store.get(), start);
  });
});

test("persists across instances and ignores a persisted start older than 48 hours", () => {
  withTempDir((dir) => {
    const file = join(dir, ".inicio-live.json");
    const start = Date.parse("2026-12-17T10:00:00Z");
    let now = start + 47 * HOUR;
    const store = createLiveStart(file, () => now);
    store.set(start);
    const reloaded = createLiveStart(file, () => now);
    assert.equal(reloaded.get(), start);

    now = start + 48 * HOUR;
    const atLimit = createLiveStart(file, () => now);
    assert.equal(atLimit.get(), start);

    now = start + 48 * HOUR + 1;
    const stale = createLiveStart(file, () => now);
    assert.equal(stale.get(), null);
  });
});

test("malformed persisted file is ignored instead of throwing", () => {
  withTempDir((dir) => {
    const file = join(dir, ".inicio-live.json");
    mkdirSync(join(dir, "sub"));
    writeFileSync(file, "{oops", "utf8");
    const store = createLiveStart(file, () => 0);
    assert.equal(store.get(), null);
  });
});
