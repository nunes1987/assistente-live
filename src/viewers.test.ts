import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_CONFIG } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createViewerMemory } from "./viewers.ts";
import type { ViewerEntry } from "./viewers.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

interface CtxOptions {
  initial?: string;
  filePath?: (dir: string) => string;
  enabled?: () => boolean;
  clock?: number;
}

function makeCtx(options: CtxOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-viewers-"));
  const filePath = options.filePath ? options.filePath(dir) : join(dir, "memoria", "viewers.json");
  if (options.initial !== undefined) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, options.initial, "utf8");
  }
  let clock = options.clock ?? 1_000_000_000_000;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const errors: string[] = [];
  const moderation = createModeration(
    { ...structuredClone(DEFAULT_CONFIG.moderation), blocklist: ["palavrao"] },
    () => clock,
  );
  const memory = createViewerMemory({
    filePath,
    now: () => clock,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    moderation,
    onError: (message) => errors.push(message),
    enabled: options.enabled,
  });
  const fireTimer = () => {
    const next = timers.shift();
    assert.ok(next, "esperava um timer agendado");
    clock += next.ms;
    next.fn();
  };
  return {
    dir,
    filePath,
    memory,
    timers,
    errors,
    moderation,
    get clock() {
      return clock;
    },
    advance: (ms: number) => {
      clock += ms;
    },
    fireTimer,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function subject(overrides: Partial<{ platform: "twitch" | "youtube" | "kick" | "teste"; userId: string; user: string }> = {}) {
  return {
    platform: "twitch" as const,
    userId: "u1",
    user: "Ana",
    ...overrides,
  };
}

function readFileEntries(filePath: string): ViewerEntry[] {
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as Array<Omit<ViewerEntry, "key"> & { key?: string }>;
  return raw.map((entry) => ({ ...entry, key: entry.key ?? `${entry.platform}:${entry.userId}` }));
}

test("record creates an entry, ignores teste/empty fields and never stores message text", () => {
  const ctx = makeCtx();
  try {
    const withText = { ...subject(), text: "segredo super secreto" };
    ctx.memory.record(withText);
    ctx.memory.record(subject({ platform: "teste", userId: "t1", user: "Painel" }));
    ctx.memory.record(subject({ userId: "" }));
    ctx.memory.record(subject({ userId: "   " }));
    ctx.memory.record(subject({ user: "" }));
    ctx.memory.record(subject({ user: "  " }));
    assert.deepEqual(ctx.memory.list(), [
      {
        key: "twitch:u1",
        platform: "twitch",
        userId: "u1",
        user: "Ana",
        firstSeen: ctx.clock,
        lastSeen: ctx.clock,
        lives: 1,
        messages: 1,
        notes: [],
      },
    ]);
    ctx.memory.flush();
    const text = readFileSync(ctx.filePath, "utf8");
    assert.equal(text.includes("segredo"), false);
    assert.equal(text.includes("Painel"), false);
    assert.equal(ctx.memory.addNote("twitch:u1", "curte Valorant"), true);
    ctx.memory.flush();
    assert.equal(readFileSync(ctx.filePath, "utf8").includes("segredo"), false);
  } finally {
    ctx.cleanup();
  }
});

test("lives increments only after a gap longer than 6 hours and the display name updates", () => {
  const ctx = makeCtx();
  try {
    const first = ctx.clock;
    ctx.memory.record(subject({ user: "Ana" }));
    ctx.advance(6 * HOUR_MS);
    ctx.memory.record(subject({ user: "Ana Nova" }));
    let [entry] = ctx.memory.list();
    assert.equal(entry.lives, 1, "exactly 6 h is not a new live");
    assert.equal(entry.messages, 2);
    assert.equal(entry.user, "Ana Nova");
    assert.equal(entry.firstSeen, first);
    assert.equal(entry.lastSeen, first + 6 * HOUR_MS);

    ctx.advance(6 * HOUR_MS + 1);
    ctx.memory.record(subject({ user: "Ana Mais Nova" }));
    [entry] = ctx.memory.list();
    assert.equal(entry.lives, 2);
    assert.equal(entry.messages, 3);
    assert.equal(entry.user, "Ana Mais Nova");
    assert.equal(entry.firstSeen, first);
    assert.equal(ctx.memory.describe(subject({ user: "Outro nome" })), "Ana Mais Nova já veio em 2 lives e mandou 3 mensagens.");
  } finally {
    ctx.cleanup();
  }
});

test("describe follows the first-live/returning formats and returns null for unknown or disabled", () => {
  let enabled = true;
  const ctx = makeCtx({ enabled: () => enabled });
  try {
    ctx.memory.record(subject());
    assert.equal(ctx.memory.describe(subject()), "Ana está na primeira live por aqui.");
    assert.equal(ctx.memory.describe(subject({ userId: "desconhecido" })), null);
    ctx.memory.addNote("twitch:u1", "curte Valorant");
    assert.equal(ctx.memory.describe(subject()), "Ana já veio em 1 lives e mandou 1 mensagens. Notas: curte Valorant.");
    assert.equal(ctx.memory.addNote("twitch:u1", "gosta de gatos"), true);
    assert.equal(
      ctx.memory.describe(subject()),
      "Ana já veio em 1 lives e mandou 1 mensagens. Notas: curte Valorant; gosta de gatos.",
    );
    enabled = false;
    assert.equal(ctx.memory.describe(subject()), null);
  } finally {
    ctx.cleanup();
  }
});

test("addNote cleans text and rejects invalid, duplicate, too long, URL, phone, email, blocklisted and NADA notes", () => {
  const ctx = makeCtx();
  try {
    ctx.memory.record(subject());
    const key = "twitch:u1";

    assert.equal(ctx.memory.addNote(key, '  "curte\n  Valorant"  '), true);
    assert.deepEqual(ctx.memory.list()[0].notes, ["curte Valorant"]);
    assert.equal(ctx.memory.addNote(key, "  CURTE   valorant  "), false, "duplicate after normalizeForMatch");
    assert.equal(ctx.memory.addNote(key, '"curte Valorant"'), false, "duplicate after cleaning quotes");

    const rejected = [
      "",
      "   ",
      '""',
      "NADA",
      "nada",
      "NADA.",
      "Nada!",
      "nada...",
      "NADA:",
      "  nada.  ",
      "meu zap 11 99999-9999",
      "me segue em www.x.com",
      "acessa https://exemplo",
      "olha site.com",
      "email a@b.com",
      "@fulano",
      "a".repeat(81),
      "isso é palavrao",
    ];
    for (const raw of rejected) {
      assert.equal(ctx.memory.addNote(key, raw), false, `deveria rejeitar: ${JSON.stringify(raw)}`);
    }
    assert.equal(ctx.memory.addNote(key, "a".repeat(80)), true, "80 chars is allowed");
    assert.equal(ctx.memory.addNote(key, "tem 12345"), true, "5 digits is allowed");
    assert.equal(ctx.memory.addNote(key, "Não gosta de nada muito difícil"), true);
    assert.equal(ctx.memory.addNote(key, "Nada mal no xadrez"), true);
    assert.equal(ctx.memory.addNote("twitch:nao-existe", "gosta de gatos"), false);
    assert.deepEqual(ctx.memory.list()[0].notes, [
      "curte Valorant",
      "a".repeat(80),
      "tem 12345",
      "Não gosta de nada muito difícil",
      "Nada mal no xadrez",
    ]);
  } finally {
    ctx.cleanup();
  }
});

test("addNote keeps only the last 5 notes, dropping the oldest", () => {
  const ctx = makeCtx();
  try {
    ctx.memory.record(subject());
    const notes = ["gosta de gatos", "joga xadrez", "assiste animes", "coleciona cartas", "toca violão", "corre de manhã"];
    for (const note of notes) assert.equal(ctx.memory.addNote("twitch:u1", note), true);
    assert.deepEqual(ctx.memory.list()[0].notes, notes.slice(1));
  } finally {
    ctx.cleanup();
  }
});

test("debounced save writes once for many changes after 10 s and forget/clear save immediately", () => {
  const ctx = makeCtx();
  try {
    ctx.memory.record(subject({ userId: "u1", user: "Ana" }));
    ctx.memory.record(subject({ userId: "u2", user: "Bia" }));
    ctx.memory.addNote("twitch:u1", "curte Valorant");
    ctx.memory.record(subject({ userId: "u3", user: "Caio" }));
    assert.equal(ctx.timers.length, 1);
    assert.equal(ctx.timers[0].ms, 10000);
    ctx.advance(5000);
    assert.equal(existsSync(ctx.filePath), false, "ainda não salvou antes do timer");

    ctx.fireTimer();
    assert.equal(ctx.timers.length, 0);
    const entries = readFileEntries(ctx.filePath);
    assert.equal(entries.length, 3);
    assert.equal(entries.find((e) => e.key === "twitch:u1")?.notes[0], "curte Valorant");
    assert.equal(existsSync(ctx.filePath + ".tmp"), false);

    assert.equal(ctx.memory.forget("twitch:u2"), true);
    assert.equal(existsSync(ctx.filePath), true);
    const afterForget = readFileEntries(ctx.filePath);
    assert.deepEqual(afterForget.map((e) => e.key).sort(), ["twitch:u1", "twitch:u3"]);
    assert.equal(ctx.memory.forget("twitch:u2"), false);
    assert.equal(ctx.memory.forget("nada"), false);

    ctx.memory.clear();
    assert.deepEqual(readFileEntries(ctx.filePath), []);
    assert.equal(readFileEntries(ctx.filePath).some((e) => e.key === "twitch:u1"), false);
    assert.deepEqual(ctx.memory.list(), []);
  } finally {
    ctx.cleanup();
  }
});

test("forget saves immediately even with a debounced timer pending, and works when disabled", () => {
  let enabled = false;
  const ctx = makeCtx({ enabled: () => enabled });
  try {
    ctx.memory.record(subject({ userId: "u1", user: "Ana" }));
    ctx.memory.record(subject({ userId: "u2", user: "Bia" }));
    assert.equal(ctx.timers.length, 1);
    assert.equal(ctx.memory.forget("twitch:u1"), true, "forget works when memory is disabled");
    const entries = readFileEntries(ctx.filePath);
    assert.deepEqual(entries.map((e) => e.key), ["twitch:u2"]);
    ctx.fireTimer();
    assert.deepEqual(readFileEntries(ctx.filePath).map((e) => e.key), ["twitch:u2"]);
    assert.equal(ctx.memory.describe(subject({ userId: "u2", user: "Bia" })), null);
  } finally {
    ctx.cleanup();
  }
});

test("flush saves now if dirty, and does nothing if clean", () => {
  const ctx = makeCtx();
  try {
    ctx.memory.record(subject());
    assert.equal(existsSync(ctx.filePath), false);
    ctx.memory.flush();
    assert.equal(existsSync(ctx.filePath), true);
    writeFileSync(ctx.filePath, '[{"externo":true}]', "utf8");
    ctx.memory.flush();
    assert.equal(readFileSync(ctx.filePath, "utf8"), '[{"externo":true}]', "não regrava quando limpo");
  } finally {
    ctx.cleanup();
  }
});

test("write failure calls onError, keeps data in memory and stays dirty", () => {
  const ctx = makeCtx({
    filePath: (dir) => {
      writeFileSync(join(dir, "bloqueio"), "nao e pasta", "utf8");
      return join(dir, "bloqueio", "viewers.json");
    },
  });
  try {
    ctx.memory.record(subject());
    ctx.memory.flush();
    assert.equal(ctx.errors.length, 1);
    assert.equal(ctx.memory.list().length, 1);
    ctx.memory.flush();
    assert.equal(ctx.errors.length, 2, "continua sujo após falha de escrita");
  } finally {
    ctx.cleanup();
  }
});

test("corrupt file loads empty, is renamed to .corrompido-<epoch>.json and onError has no viewer data", () => {
  const ctx = makeCtx({ initial: '{"quebrado": "FulanoSecreto"' });
  try {
    assert.deepEqual(ctx.memory.list(), []);
    assert.equal(ctx.errors.length, 1);
    assert.equal(ctx.errors[0].includes("FulanoSecreto"), false);
    assert.equal(existsSync(ctx.filePath), false);
    const renamed = `${ctx.filePath}.corrompido-${ctx.clock}.json`;
    assert.equal(existsSync(renamed), true);
    assert.equal(readFileSync(renamed, "utf8"), '{"quebrado": "FulanoSecreto"');
    ctx.memory.record(subject());
    ctx.memory.flush();
    assert.equal(existsSync(ctx.filePath), true);
    assert.equal(readFileEntries(ctx.filePath).length, 1);
  } finally {
    ctx.cleanup();
  }
});

test("corrupt file whose rename fails does not throw and still calls onError once", () => {
  const clock = 1_700_000_000_000;
  const ctx = makeCtx({ clock, filePath: (dir) => join(dir, "viewers.json") });
  try {
    writeFileSync(ctx.filePath, "{oops", "utf8");
    const renamed = `${ctx.filePath}.corrompido-${clock}.json`;
    mkdirSync(renamed, { recursive: true });
    writeFileSync(join(renamed, "ocupado"), "x", "utf8");
    const memory = createViewerMemory({
      filePath: ctx.filePath,
      now: () => clock,
      setTimer: () => 0,
      moderation: ctx.moderation,
      onError: (message) => ctx.errors.push(message),
    });
    assert.deepEqual(memory.list(), []);
    assert.equal(ctx.errors.length, 1);
    assert.equal(existsSync(ctx.filePath), true);
  } finally {
    ctx.cleanup();
  }
});

test("load validates entries, filters notes and drops unknown platforms", () => {
  const clock = 1_700_000_000_000;
  const base = {
    platform: "twitch",
    userId: "u1",
    user: "Ana",
    firstSeen: clock - 1000,
    lastSeen: clock - 10,
    lives: 2,
    messages: 5,
  };
  const initial = JSON.stringify([
    { ...base, notes: ["n1", "n2", "n3", "n4", "n5", "n6", 7, "x".repeat(81)] },
    { ...base, userId: "u2", notes: "nao e lista" },
    { ...base, userId: "u3", platform: "teste" },
    { ...base, userId: "u4", lives: "duas" },
    { ...base, userId: "u5", lastSeen: "ontem" },
    "lixo",
    null,
    { ...base, userId: "u6", firstSeen: clock - 500, lastSeen: clock - 20, lives: 1, messages: 1, notes: null },
  ]);
  const ctx = makeCtx({ clock, initial });
  try {
    const list = ctx.memory.list();
    assert.deepEqual(list.map((e) => e.key).sort(), ["twitch:u1", "twitch:u2", "twitch:u6"]);
    const u1 = list.find((e) => e.key === "twitch:u1");
    assert.deepEqual(u1?.notes, ["n2", "n3", "n4", "n5", "n6"]);
    const u2 = list.find((e) => e.key === "twitch:u2");
    assert.deepEqual(u2?.notes, []);
    const u6 = list.find((e) => e.key === "twitch:u6");
    assert.equal(u6?.notes.length, 0);
  } finally {
    ctx.cleanup();
  }
});

test("load filters notes like addNote and rewrites the file without dropped notes or expired entries", () => {
  const clock = 1_700_000_000_000;
  const base = {
    platform: "twitch",
    userId: "u1",
    user: "Ana",
    firstSeen: clock - 1000,
    lastSeen: clock - 10,
    lives: 2,
    messages: 5,
  };
  const initial = JSON.stringify([
    {
      ...base,
      notes: [
        "curte Valorant",
        "meu zap 11 99999-9999",
        "NADA",
        "NADA.",
        "www.x.com",
        "@fulano",
        "123456",
        "palavrao",
        "Curte valorant",
        '  "gosta de gatos"  ',
      ],
    },
    {
      ...base,
      userId: "velho",
      user: "Velho",
      firstSeen: clock - 181 * DAY_MS,
      lastSeen: clock - 181 * DAY_MS,
      lives: 1,
      messages: 1,
      notes: [],
    },
  ]);
  const ctx = makeCtx({ clock, initial });
  try {
    assert.equal(ctx.timers.length, 1, "carregar com dados removidos agenda a gravação adiada");
    assert.equal(ctx.timers[0].ms, 10000);
    const u1 = ctx.memory.list().find((e) => e.key === "twitch:u1");
    assert.deepEqual(u1?.notes, ["curte Valorant", "gosta de gatos"]);
    ctx.fireTimer();
    const raw = readFileSync(ctx.filePath, "utf8");
    for (const removed of ["99999-9999", "velho", "NADA", "www.x.com", "@fulano", "123456", "palavrao"]) {
      assert.equal(raw.includes(removed), false, `arquivo não pode conter ${removed}`);
    }
    assert.equal(raw.includes("curte Valorant"), true);
    assert.equal(raw.includes("gosta de gatos"), true);
    assert.deepEqual(readFileEntries(ctx.filePath).map((e) => e.key), ["twitch:u1"]);
  } finally {
    ctx.cleanup();
  }
});

test("retention drops entries older than 180 days on load and before save, and keeps at most 5000", () => {
  const clock = 1_700_000_000_000;
  const entry = (userId: string, lastSeen: number) => ({
    platform: "twitch",
    userId,
    user: `User ${userId}`,
    firstSeen: lastSeen,
    lastSeen,
    lives: 1,
    messages: 1,
    notes: [],
  });
  const old = entry("velho", clock - 181 * DAY_MS);
  const recent = entry("recente", clock - 10 * DAY_MS);
  const ctx = makeCtx({ clock, initial: JSON.stringify([old, recent]) });
  try {
    assert.deepEqual(ctx.memory.list().map((e) => e.key), ["twitch:recente"]);
  } finally {
    ctx.cleanup();
  }

  const many = Array.from({ length: 5001 }, (_, i) => entry(`u${i}`, clock - 5001 + i));
  const big = makeCtx({ clock, initial: JSON.stringify(many) });
  try {
    const list = big.memory.list(6000);
    assert.equal(list.length, 5000);
    assert.equal(list[0].key, "twitch:u5000");
    assert.equal(list[list.length - 1].key, "twitch:u1");
    assert.equal(list.some((e) => e.key === "twitch:u0"), false);
  } finally {
    big.cleanup();
  }

  const save = makeCtx();
  try {
    save.memory.record(subject({ userId: "velho", user: "Velho" }));
    save.advance(181 * DAY_MS);
    save.memory.record(subject({ userId: "novo", user: "Novo" }));
    save.memory.flush();
    const entries = readFileEntries(save.filePath);
    assert.deepEqual(entries.map((e) => e.key), ["twitch:novo"]);
  } finally {
    save.cleanup();
  }
});

test("list sorts by lastSeen descending, respects the limit and returns copies with key", () => {
  const ctx = makeCtx();
  try {
    ctx.memory.record(subject({ userId: "u1", user: "Ana" }));
    ctx.advance(1000);
    ctx.memory.record(subject({ userId: "u2", user: "Bia" }));
    ctx.advance(1000);
    ctx.memory.record(subject({ userId: "u1", user: "Ana" }));
    const list = ctx.memory.list();
    assert.deepEqual(list.map((e) => e.key), ["twitch:u1", "twitch:u2"]);
    assert.equal(list[0].lastSeen, ctx.clock);
    assert.equal(ctx.memory.list(1).length, 1);
    list[0].notes.push("mutacao externa");
    list[0].user = "Outro";
    const fresh = ctx.memory.list();
    assert.equal(fresh[0].user, "Ana");
    assert.deepEqual(fresh[0].notes, []);
  } finally {
    ctx.cleanup();
  }
});
