import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createModeration,
  fold,
  normalizeForMatch,
  SPAM_CAPS_MIN_LETTERS,
  SPAM_CAPS_RATIO,
  SPAM_FLOOD_MAX,
  SPAM_FLOOD_WINDOW_MS,
  SPAM_HISTORY_MAX,
  SPAM_REPEAT_WINDOW_MS,
} from "./moderation.ts";

function makeMod(config = {}) {
  let clock = 0;
  const mod = createModeration(
    {
      maxInputChars: 20,
      userCooldownSec: 30,
      globalCooldownSec: 5,
      maxQueue: 3,
      blocklist: ["Palavrão"],
      antiSpam: true,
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

test("fold catches leet, punctuation, spacing and stretched letters the same way for entry and text", () => {
  for (const disguise of ["p0rr4", "p.o.r.r.a", "P-O-R-R-A", "poooorra", "p o r r a", "PORRA", "pôrrã"]) {
    assert.equal(fold(disguise), "pora", `fold(${disguise})`);
  }
  assert.equal(fold("por razões"), "por razoes");
  assert.equal(fold("pô, rapaz"), "po, rapaz");
  assert.equal(fold("porta"), "porta");
  assert.equal(fold("4m1g0 $0u @qui"), "amigo sou aqui");
  assert.equal(fold("  p   o   r   r   a  "), "pora");
});

test("blocklist entry porra blocks disguised forms and keeps normal words", () => {
  const blocks = (text: string) => {
    const { mod: m } = makeMod({ blocklist: ["porra"], maxInputChars: 100 });
    return m.checkInput(mod, text);
  };
  for (const text of ["p0rr4", "p.o.r.r.a", "P-O-R-R-A", "poooorra", "p o r r a", "PORRA", "porradinha"]) {
    assert.deepEqual(blocks(text), { ok: false, reason: "blocked" }, text);
  }
  for (const text of ["por razões", "porta", "pô, rapaz"]) {
    assert.deepEqual(blocks(text), { ok: true }, text);
  }
});

test("blocklist aliases are dropped when their folded form is empty", () => {
  const { mod: m } = makeMod({ blocklist: ["...", "---"], maxInputChars: 100 });
  assert.deepEqual(m.checkInput(mod, "texto normal"), { ok: true });
});

test("folded blocklist catches c.u and c u for entry cu, keeps substring matches, misses split symbol tokens", () => {
  const blocks = (text: string) => {
    const { mod: m } = makeMod({ blocklist: ["cu"], maxInputChars: 100 });
    return m.checkInput(mod, text);
  };
  assert.equal(blocks("c.u").ok, false);
  assert.equal(blocks("c u").ok, false);
  assert.equal(blocks("secura").ok, false, "substring matches stay as before");
  assert.equal(blocks("c . u").ok, true);
  assert.equal(blocks("casa").ok, true);
});

test("checkOutput also catches disguised blocklist entries", () => {
  const { mod: m } = makeMod({ blocklist: ["porra"] });
  assert.deepEqual(m.checkOutput("resposta com p0rr4"), { ok: false, reason: "blocked" });
  assert.deepEqual(m.checkOutput("resposta normal"), { ok: true });
});

test("spam constants match the documented limits", () => {
  assert.equal(SPAM_CAPS_MIN_LETTERS, 10);
  assert.equal(SPAM_CAPS_RATIO, 0.7);
  assert.equal(SPAM_REPEAT_WINDOW_MS, 300_000);
  assert.equal(SPAM_FLOOD_WINDOW_MS, 30_000);
  assert.equal(SPAM_FLOOD_MAX, 5);
});

test("checkSpam blocks links and lets numbers and plain text pass", () => {
  const fresh = () => makeMod().mod;
  assert.deepEqual(fresh().checkSpam(viewer, "olha www.site.com"), { ok: false, reason: "link" });
  assert.deepEqual(fresh().checkSpam(viewer, "veja https://x.y"), { ok: false, reason: "link" });
  assert.deepEqual(fresh().checkSpam(viewer, "WWW.SITE.COM"), { ok: false, reason: "link" });
  assert.deepEqual(fresh().checkSpam(viewer, "site.com.br"), { ok: false, reason: "link" });
  assert.deepEqual(fresh().checkSpam(viewer, "3.5 de nota"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "oi gente"), { ok: true });
});

test("checkSpam blocks CAPS at 10+ letters and 70% uppercase, allows short or mixed text", () => {
  const fresh = () => makeMod().mod;
  assert.deepEqual(fresh().checkSpam(viewer, "OI"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "ABCDEFGHI"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "ABCDEFghij"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "Olha isso aqui gente"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "OLHA ISSO AQUI GENTE"), { ok: false, reason: "caps" });
  assert.deepEqual(fresh().checkSpam(viewer, "ABCDEFGijk"), { ok: false, reason: "caps" });
});

test("checkSpam CAPS collapses runs of the same letter (case-insensitive) before counting", () => {
  const fresh = () => makeMod().mod;
  assert.deepEqual(fresh().checkSpam(viewer, "KKKKKKKKKK"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "KKKKKKKKKKKKKKK"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "AAAAAAAAAAAA"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "kkKkkKKkkK"), { ok: true });
  assert.deepEqual(fresh().checkSpam(viewer, "OLHA ISSO AQUI GENTE"), { ok: false, reason: "caps" });
  assert.deepEqual(fresh().checkSpam(viewer, "!mascote OLHA ISSO AQUI GENTE"), { ok: false, reason: "caps" });
});

test("checkSpam blocks the same text within 5 minutes and checks only previous 3 messages", () => {
  const { mod: m, advance } = makeMod();
  assert.deepEqual(m.checkSpam(viewer, "Bom dia pessoal"), { ok: true });
  advance(1_000);
  assert.deepEqual(m.checkSpam(viewer, "Bom DIA pessoal"), { ok: false, reason: "repeated" });
  assert.deepEqual(m.checkSpam(other, "Bom dia pessoal"), { ok: true }, "other users are independent");

  const sliding = makeMod();
  assert.deepEqual(sliding.mod.checkSpam(viewer, "a1"), { ok: true });
  sliding.advance(1);
  assert.deepEqual(sliding.mod.checkSpam(viewer, "b2"), { ok: true });
  sliding.advance(1);
  assert.deepEqual(sliding.mod.checkSpam(viewer, "c3"), { ok: true });
  sliding.advance(1);
  assert.deepEqual(sliding.mod.checkSpam(viewer, "d4"), { ok: true });
  sliding.advance(1);
  assert.deepEqual(sliding.mod.checkSpam(viewer, "a1"), { ok: true }, "a1 fell out of the last 3");
  sliding.advance(1);
  assert.deepEqual(sliding.mod.checkSpam(viewer, "a1"), { ok: false, reason: "repeated" });
});

test("checkSpam allows the same text again after 5 minutes", () => {
  const before = makeMod();
  before.mod.checkSpam(viewer, "Bom dia pessoal");
  before.advance(299_999);
  assert.deepEqual(before.mod.checkSpam(viewer, "Bom dia pessoal"), { ok: false, reason: "repeated" });

  const after = makeMod();
  assert.deepEqual(after.mod.checkSpam(viewer, "Bom dia pessoal"), { ok: true });
  after.advance(300_000);
  assert.deepEqual(after.mod.checkSpam(viewer, "Bom dia pessoal"), { ok: true });
});

test("checkSpam blocks the 6th message within 30 s as flood, per user", () => {
  const { mod: m, advance } = makeMod();
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(m.checkSpam(viewer, `mensagem numero ${i}`), { ok: true }, `message ${i + 1}`);
    advance(1_000);
  }
  assert.deepEqual(m.checkSpam(viewer, "mensagem numero 5"), { ok: false, reason: "flood" });
  assert.deepEqual(m.checkSpam(other, "mensagem numero 5"), { ok: true }, "flood is per user");
  advance(30_000);
  assert.deepEqual(m.checkSpam(viewer, "mensagem numero 6"), { ok: true }, "after 30 s the window is clear");
});

test("checkSpam checks link, caps, repeated and flood in that order and records rejected messages", () => {
  const fresh = makeMod().mod;
  assert.deepEqual(fresh.checkSpam(viewer, "OLHA WWW.SITE.COM"), { ok: false, reason: "link" });
  assert.deepEqual(fresh.checkSpam(viewer, "OLHA WWW.SITE.COM"), { ok: false, reason: "link" }, "link wins over caps and repeated");

  const { mod: m } = makeMod();
  assert.deepEqual(m.checkSpam(viewer, "bom dia"), { ok: true });
  assert.deepEqual(m.checkSpam(viewer, "x1"), { ok: true });
  assert.deepEqual(m.checkSpam(viewer, "bom dia"), { ok: false, reason: "repeated" });
  assert.deepEqual(m.checkSpam(viewer, "x2"), { ok: true });
  assert.deepEqual(m.checkSpam(viewer, "x3"), { ok: true });
  assert.deepEqual(m.checkSpam(viewer, "bom dia"), { ok: false, reason: "repeated" }, "repeated wins over flood on the 6th");
});

test("checkSpam exempts mods, broadcaster, platform teste and antiSpam false, and never tracks them", () => {
  for (const subject of [mod, { ...viewer, isBroadcaster: true }, { ...viewer, platform: "teste" }]) {
    const { mod: m } = makeMod();
    for (let i = 0; i < 10; i++) {
      assert.deepEqual(m.checkSpam(subject, "OLHA WWW.SITE.COM"), { ok: true });
      assert.deepEqual(m.checkSpam(subject, "OI"), { ok: true });
    }
  }
  const { mod: off } = makeMod({ antiSpam: false });
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(off.checkSpam(viewer, "OLHA WWW.SITE.COM"), { ok: true });
    assert.deepEqual(off.checkSpam(viewer, "OI"), { ok: true });
  }
  const { mod: m } = makeMod();
  for (let i = 0; i < 6; i++) m.checkSpam({ ...viewer, isBroadcaster: true }, "OI");
  assert.deepEqual(m.checkSpam(viewer, "OI"), { ok: true }, "exempt calls do not feed the user history");
});

test("checkSpam per-user history keeps at most the 6 most recent entries and still detects repeat and flood", () => {
  const { mod: m, advance } = makeMod();
  assert.equal(SPAM_HISTORY_MAX, 6);
  for (let i = 0; i < 100; i++) {
    m.checkSpam(viewer, `mensagem ${i}`);
    advance(100);
  }
  assert.equal(m.spamHistorySize("twitch:1"), 6, "histórico por usuário limitado a 6 entradas");
  advance(31_000);
  assert.deepEqual(m.checkSpam(viewer, "mensagem 98"), { ok: false, reason: "repeated" });
  for (let i = 1; i <= 4; i++) {
    advance(1_000);
    assert.deepEqual(m.checkSpam(viewer, `nova ${i}`), { ok: true }, `nova ${i}`);
  }
  advance(1_000);
  assert.deepEqual(m.checkSpam(viewer, "nova 5"), { ok: false, reason: "flood" });
  assert.ok(m.spamHistorySize("twitch:1") <= 6);
});

test("checkSpam history keeps at most 1000 users, evicting the oldest last message", () => {
  const { mod: m, advance } = makeMod();
  assert.deepEqual(m.checkSpam(viewer, "primeira mensagem"), { ok: true });
  for (let i = 2; i <= 1001; i++) {
    advance(1);
    assert.deepEqual(m.checkSpam({ ...viewer, userId: `u${i}` }, "mensagem unica"), { ok: true });
  }
  assert.deepEqual(m.checkSpam(viewer, "primeira mensagem"), { ok: true }, "oldest user was evicted");
  assert.deepEqual(
    m.checkSpam({ ...viewer, userId: "u1001" }, "mensagem unica"),
    { ok: false, reason: "repeated" },
    "most recent user is still tracked",
  );
});
