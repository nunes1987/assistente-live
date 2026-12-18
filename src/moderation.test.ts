import { test } from "node:test";
import assert from "node:assert/strict";
import { createModeration, normalizeForMatch } from "./moderation.ts";

function makeMod(config = {}) {
  let clock = 0;
  const mod = createModeration(
    {
      maxInputChars: 20,
      userCooldownSec: 30,
      globalCooldownSec: 5,
      maxQueue: 3,
      blocklist: ["Palavrão"],
      ...config,
    },
    () => clock,
  );
  return {
    mod,
    advance(ms: number) {
      clock += ms;
    },
  };
}

const viewer = { platform: "twitch", userId: "1", isMod: false, isBroadcaster: false };
const other = { platform: "twitch", userId: "2", isMod: false, isBroadcaster: false };
const mod = { platform: "twitch", userId: "3", isMod: true, isBroadcaster: false };

test("normalizeForMatch strips accents and lowercases", () => {
  assert.equal(normalizeForMatch("Palavrão ÇÃO"), "palavrao cao");
});

test("user cooldown blocks 2nd message within 30 s and allows after", () => {
  const { mod: m, advance } = makeMod();
  assert.deepEqual(m.checkInput(viewer, "oi"), { ok: true });
  advance(10_000);
  assert.deepEqual(m.checkInput(viewer, "oi de novo"), { ok: false, reason: "user_cooldown" });
  advance(20_000);
  assert.deepEqual(m.checkInput(viewer, "oi de novo"), { ok: true });
});

test("global cooldown blocks another user", () => {
  const { mod: m, advance } = makeMod({ userCooldownSec: 0 });
  assert.deepEqual(m.checkInput(viewer, "oi"), { ok: true });
  advance(1_000);
  assert.deepEqual(m.checkInput(other, "oi"), { ok: false, reason: "global_cooldown" });
  advance(4_000);
  assert.deepEqual(m.checkInput(other, "oi"), { ok: true });
});

test("moderator bypasses cooldowns but not blocklist or length", () => {
  const { mod: m } = makeMod();
  assert.deepEqual(m.checkInput(viewer, "oi"), { ok: true });
  assert.deepEqual(m.checkInput(mod, "oi mod"), { ok: true });
  assert.deepEqual(m.checkInput(mod, "oi mod de novo"), { ok: true });
  assert.deepEqual(m.checkInput(mod, "palavrao"), { ok: false, reason: "blocked" });
  assert.deepEqual(m.checkInput(mod, "x".repeat(21)), { ok: false, reason: "too_long" });
});

test("blocklist matches accents and case", () => {
  const { mod: m } = makeMod();
  assert.deepEqual(m.checkInput(viewer, "isso e PALAVRAO"), { ok: false, reason: "blocked" });
});

test("too long prompt is rejected", () => {
  const { mod: m } = makeMod();
  assert.deepEqual(m.checkInput(viewer, "x".repeat(21)), { ok: false, reason: "too_long" });
});

test("rejected message does not start a cooldown", () => {
  const { mod: m } = makeMod();
  assert.deepEqual(m.checkInput(viewer, "x".repeat(21)), { ok: false, reason: "too_long" });
  assert.deepEqual(m.checkInput(viewer, "oi"), { ok: true });
});

test("checkOutput blocks only blocklisted text", () => {
  const { mod: m } = makeMod();
  assert.deepEqual(m.checkOutput("resposta normal"), { ok: true });
  assert.deepEqual(m.checkOutput("que PALAVRAO"), { ok: false, reason: "blocked" });
});

test("truncate respects 200 for youtube and ends with ellipsis", () => {
  const { mod: m } = makeMod();
  const text = Array.from({ length: 60 }, (_, i) => `palavra${i}`).join(" ");
  const out = m.truncate(text, "youtube");
  assert.ok(out.length <= 200);
  assert.ok(out.endsWith("…"));
  assert.ok(!out.slice(0, -1).endsWith(" "));
  assert.equal(m.truncate("curto", "youtube"), "curto");
});
