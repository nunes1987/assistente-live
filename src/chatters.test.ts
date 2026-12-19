import { test } from "node:test";
import assert from "node:assert/strict";
import { createChatters, normalizeChatterName } from "./chatters.ts";
import type { ChatMessage } from "./pipeline.ts";

function msg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    platform: "twitch",
    userId: "u1",
    user: "Viewer",
    text: "oi",
    isMod: false,
    isBroadcaster: false,
    ...overrides,
  };
}

test("normalizeChatterName strips accents, lowercases and keeps only letters and digits", () => {
  assert.equal(normalizeChatterName("João_123!"), "joao123");
  assert.equal(normalizeChatterName("  Maria Clara  "), "mariaclara");
  assert.equal(normalizeChatterName("ÀÉÎÕÜ"), "aeiou");
});

test("records distinct users most recent first, deduped by platform+userId and capped at 50", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: [] });
  chatters.record(msg({ platform: "twitch", userId: "1", user: "Ana", login: "ana_tv" }));
  chatters.record(msg({ platform: "twitch", userId: "2", user: "Bia" }));
  chatters.record(msg({ platform: "youtube", userId: "1", user: "Outro Um" }));
  chatters.record(msg({ platform: "twitch", userId: "1", user: "Ana Atualizada", login: "ana_tv" }));
  const list = chatters.list();
  assert.equal(list.length, 3);
  assert.equal(list[0].user, "Ana Atualizada");
  assert.equal(list[0].login, "ana_tv");
  assert.equal(list[1].platform, "youtube");
  assert.equal(list[2].userId, "2");

  for (let i = 0; i < 60; i++) {
    chatters.record(msg({ platform: "twitch", userId: `x${i}`, user: `User${i}` }));
  }
  assert.equal(chatters.list().length, 50);
  assert.equal(chatters.list()[0].user, "User59");
  assert.equal(chatters.list().some((c) => c.user === "Bia"), false);
});

test("record excludes the bot itself, ignored users and panel test messages", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: ["BotChat"] });
  chatters.record(msg({ userId: "b", user: "Mascote" }));
  chatters.record(msg({ userId: "c", user: "botchat" }));
  chatters.record(msg({ platform: "teste", userId: "painel", user: "Painel", isBroadcaster: true }));
  chatters.record(msg({ userId: "a", user: "Ana" }));
  assert.deepEqual(
    chatters.list().map((c) => c.user),
    ["Ana"],
  );
});

test("records authors of messages without trigger and rejected messages too (pipeline integration)", async () => {
  const { createPipeline } = await import("./pipeline.ts");
  const { DEFAULT_CONFIG } = await import("./config.ts");
  const { createModeration } = await import("./moderation.ts");
  const config = structuredClone(DEFAULT_CONFIG);
  config.bot.ignoreUsers = ["Ignorado"];
  const chatters = createChatters({ botName: config.bot.name, ignoreUsers: config.bot.ignoreUsers });
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => ({ text: "oi", expression: "neutro" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "persona",
    chatters,
  });
  pipeline.handle(msg({ userId: "1", user: "SemGatilho", text: "só conversando" }));
  pipeline.handle(msg({ userId: "2", user: "Ignorado", text: "!mascote oi" }));
  pipeline.handle(msg({ userId: "3", user: "Mascote", text: "!mascote oi" }));
  pipeline.handle(msg({ platform: "teste", userId: "p", user: "Painel", text: "!mascote oi", isBroadcaster: true }));
  pipeline.handle(msg({ userId: "4", user: "Chamou", text: "!mascote oi" }));
  pipeline.setMuted(true);
  pipeline.handle(msg({ userId: "5", user: "Mudo", text: "!mascote oi" }));
  assert.deepEqual(
    chatters.list().map((c) => c.user),
    ["Mudo", "Chamou", "SemGatilho"],
  );
});

test("resolve matches exact display name or login, ignoring case and accents", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: [] });
  chatters.record(msg({ userId: "1", user: "João Silva", login: "joao_123" }));
  chatters.record(msg({ userId: "2", user: "Bia", login: "bia" }));
  const byName = chatters.resolve("joão silva");
  assert.equal(byName.ok, true);
  assert.equal(byName.ok && byName.chatter.user, "João Silva");
  const byLogin = chatters.resolve("JOAO_123");
  assert.equal(byLogin.ok && byLogin.chatter.user, "João Silva");
  const accented = chatters.resolve("joao_123");
  assert.equal(accented.ok && accented.chatter.userId, "1");
});

test("resolve matches a unique substring or a query that contains the user name", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: [] });
  chatters.record(msg({ userId: "1", user: "João Silva", login: "joao_123" }));
  chatters.record(msg({ userId: "2", user: "Bia", login: "bia" }));
  const sub = chatters.resolve("joao");
  assert.equal(sub.ok && sub.chatter.user, "João Silva");
  const contains = chatters.resolve("o joão silva aí");
  assert.equal(contains.ok && contains.chatter.user, "João Silva");
});

test("resolve returns ambiguous with up to 3 names when more than one matches", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: [] });
  chatters.record(msg({ userId: "1", user: "Ana Clara" }));
  chatters.record(msg({ userId: "2", user: "Ana Beatriz" }));
  chatters.record(msg({ userId: "3", user: "Ana Paula" }));
  chatters.record(msg({ userId: "4", user: "Ana Lu" }));
  const result = chatters.resolve("ana");
  assert.equal(result.ok, false);
  if (result.ok === false && result.motivo === "ambiguo") {
    assert.equal(result.opcoes.length, 3);
    assert.deepEqual(result.opcoes.slice().sort(), ["Ana Beatriz", "Ana Lu", "Ana Paula"]);
  } else {
    assert.fail("esperava ambiguo");
  }
});

test("resolve returns nao_encontrado when nothing matches", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: [] });
  chatters.record(msg({ userId: "1", user: "Bia" }));
  assert.deepEqual(chatters.resolve("carlos"), { ok: false, motivo: "nao_encontrado" });
  assert.deepEqual(chatters.resolve("   "), { ok: false, motivo: "nao_encontrado" });
});

test("resolve never matches protected users: broadcaster, moderator, bot or ignored", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: ["BotChat"] });
  chatters.record(msg({ userId: "1", user: "Streamer", isBroadcaster: true }));
  chatters.record(msg({ userId: "2", user: "Moderadora", isMod: true }));
  chatters.record(msg({ userId: "3", user: "Bia" }));
  assert.deepEqual(chatters.resolve("Streamer"), { ok: false, motivo: "protegido" });
  assert.deepEqual(chatters.resolve("moderadora"), { ok: false, motivo: "protegido" });
  assert.deepEqual(chatters.resolve("Mascote"), { ok: false, motivo: "protegido" });
  assert.deepEqual(chatters.resolve("botchat"), { ok: false, motivo: "protegido" });
  const ok = chatters.resolve("Bia");
  assert.equal(ok.ok, true);
});

test("protection is sticky: a later event without mod or broadcaster flags keeps the user protected", () => {
  const chatters = createChatters({ botName: "Mascote", ignoreUsers: [] });
  chatters.record(msg({ userId: "1", user: "Moderadora", login: "mod", isMod: true }));
  chatters.record(msg({ userId: "1", user: "Moderadora Nova", login: "mod", isMod: false }));
  assert.deepEqual(chatters.resolve("Moderadora Nova"), { ok: false, motivo: "protegido" });
  chatters.record(msg({ userId: "2", user: "Streamer", login: "dono", isBroadcaster: true }));
  chatters.record(msg({ userId: "2", user: "Streamer", login: "dono", isBroadcaster: false }));
  assert.deepEqual(chatters.resolve("Streamer"), { ok: false, motivo: "protegido" });
  const listed = chatters.list();
  assert.equal(listed.find((c) => c.userId === "1")?.isMod, true);
  assert.equal(listed.find((c) => c.userId === "1")?.user, "Moderadora Nova");
  assert.equal(listed.find((c) => c.userId === "2")?.isBroadcaster, true);
});
