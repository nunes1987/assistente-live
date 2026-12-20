import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "./config.ts";
import type { Config } from "./config.ts";
import { createModeration } from "./moderation.ts";
import type { Moderation } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import type { ChatMessage, OverlayMessage, Pipeline } from "./pipeline.ts";
import type { LlmMessage, ToolDefinition } from "./llm.ts";

const flush = async (times = 12) => {
  for (let i = 0; i < times; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

function msg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    platform: "twitch",
    userId: "u1",
    user: "Viewer",
    text: "!mascote oi, tudo bem?",
    isMod: false,
    isBroadcaster: false,
    ...overrides,
  };
}

function makeCtx() {
  let clock = 0;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const askCalls: Array<{ system: string; user: string }> = [];
  const chatCalls: Array<{ messages: LlmMessage[]; tools?: ToolDefinition[] }> = [];
  const replies: Array<{ platform: string; text: string; user: string }> = [];
  const broadcasts: OverlayMessage[] = [];
  const spamCalls: Array<{ userId: string; text: string }> = [];
  const config: Config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;

  const realModeration = createModeration(config.moderation, () => clock);
  const moderation: Moderation = {
    ...realModeration,
    checkSpam: (subject, text) => {
      spamCalls.push({ userId: subject.userId, text });
      return realModeration.checkSpam(subject, text);
    },
  };

  const pipeline: Pipeline = createPipeline({
    config,
    llm: {
      ask: async (system, user) => {
        askCalls.push({ system, user });
        return { text: "Oi!", expression: "feliz" as const };
      },
      chat: async (messages, tools) => {
        chatCalls.push({ messages, tools });
        return { content: "[neutro] ok", toolCalls: [] };
      },
    },
    moderation,
    overlay: { broadcast: (message) => broadcasts.push(message) },
    reply: async (platform, text, user) => {
      replies.push({ platform, text, user });
    },
    now: () => clock,
    getPersona: () => "Você é o Mascote.",
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
  });

  return {
    pipeline,
    config,
    timers,
    askCalls,
    chatCalls,
    replies,
    broadcasts,
    spamCalls,
    advance: (ms: number) => {
      clock += ms;
    },
    fireTimer: () => {
      const next = timers.shift();
      assert.ok(next, "esperava um timer agendado");
      clock += next.ms;
      next.fn();
    },
  };
}

test("triggered link message is dropped as link and never calls the LLM", async () => {
  const ctx = makeCtx();
  ctx.pipeline.handle(msg({ text: "!mascote olha www.site.com" }));
  await flush();
  assert.equal(ctx.askCalls.length, 0);
  assert.equal(ctx.chatCalls.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.equal(ctx.broadcasts.length, 0);
  const drops = ctx.pipeline.state().log.filter((e) => e.kind === "drop");
  assert.deepEqual(drops.map((e) => e.text), ["link"]);
  assert.equal(ctx.spamCalls.length, 1);
  assert.equal(ctx.spamCalls[0].text, "!mascote olha www.site.com");
});

test("untriggered spam outside AFK is checked once and not logged", async () => {
  const ctx = makeCtx();
  ctx.pipeline.handle(msg({ text: "olha www.site.com" }));
  ctx.pipeline.handle(msg({ text: "mensagem normal sem gatilho" }));
  await flush();
  assert.equal(ctx.spamCalls.length, 2);
  assert.deepEqual(ctx.pipeline.state().log, []);
  assert.equal(ctx.askCalls.length, 0);
  assert.equal(ctx.timers.length, 0);
});

test("triggered CAPS message is dropped as caps without LLM", async () => {
  const ctx = makeCtx();
  ctx.pipeline.handle(msg({ text: "!mascote OLHA ISSO AQUI GENTE" }));
  await flush();
  assert.equal(ctx.askCalls.length, 0);
  assert.equal(ctx.replies.length, 0);
  assert.deepEqual(
    ctx.pipeline.state().log.filter((e) => e.kind === "drop").map((e) => e.text),
    ["caps"],
  );
});

test("AFK: triggered spam message is dropped once, not twice", async () => {
  const ctx = makeCtx();
  ctx.pipeline.setAfk(true);
  ctx.pipeline.handle(msg({ text: "!mascote olha www.site.com" }));
  await flush();
  assert.equal(ctx.askCalls.length, 0);
  const drops = ctx.pipeline.state().log.filter((e) => e.kind === "drop");
  assert.deepEqual(drops.map((e) => e.text), ["link"]);
});

test("AFK: untriggered CAPS message is not stored and logs drop caps", async () => {
  const ctx = makeCtx();
  ctx.pipeline.setAfk(true);
  ctx.pipeline.handle(msg({ text: "OLHA ISSO AQUI GENTE" }));
  await flush();
  const drops = ctx.pipeline.state().log.filter((e) => e.kind === "drop");
  assert.deepEqual(drops.map((e) => e.text), ["caps"]);
  assert.equal(ctx.pipeline.state().log.some((e) => e.kind === "in"), false);
  ctx.fireTimer();
  await flush();
  assert.equal(ctx.askCalls.length, 0, "AFK never answers the dropped message");
  assert.equal(ctx.replies.length, 0);
});

test("AFK: untriggered flood messages are not stored; the 6th logs drop flood", async () => {
  const ctx = makeCtx();
  ctx.pipeline.setAfk(true);
  for (let i = 0; i < 5; i++) ctx.pipeline.handle(msg({ text: `mensagem ${i}` }));
  await flush();
  assert.equal(ctx.pipeline.state().log.some((e) => e.kind === "drop"), false);
  ctx.pipeline.handle(msg({ text: "mensagem 5" }));
  await flush();
  const drops = ctx.pipeline.state().log.filter((e) => e.kind === "drop");
  assert.deepEqual(drops.map((e) => e.text), ["flood"]);
  ctx.fireTimer();
  await flush();
  assert.equal(ctx.askCalls.length, 1);
  assert.equal(ctx.askCalls[0].user.includes("mensagem 5"), false, "flooded message must not enter AFK memory");
  assert.equal(ctx.askCalls[0].user.includes("mensagem 4"), true);
});

test("triggered repeated message is answered once, then dropped as repeated", async () => {
  const ctx = makeCtx();
  ctx.pipeline.handle(msg({ text: "!mascote bom dia pessoal" }));
  await flush();
  assert.equal(ctx.askCalls.length, 1);
  assert.equal(ctx.replies.length, 1);
  ctx.pipeline.handle(msg({ text: "!mascote bom dia pessoal" }));
  await flush();
  assert.equal(ctx.askCalls.length, 1);
  const drops = ctx.pipeline.state().log.filter((e) => e.kind === "drop");
  assert.deepEqual(drops.map((e) => e.text), ["repeated"]);
});

test("normal triggered message still answered with anti-spam on", async () => {
  const ctx = makeCtx();
  ctx.pipeline.handle(msg());
  await flush();
  assert.equal(ctx.askCalls.length, 1);
  assert.equal(ctx.chatCalls.length, 0);
  assert.deepEqual(ctx.replies, [{ platform: "twitch", text: "Oi!", user: "Viewer" }]);
  assert.equal(ctx.pipeline.state().log.some((e) => e.kind === "drop"), false);
});

test("moderator and broadcaster link messages pass anti-spam", async () => {
  const ctx = makeCtx();
  ctx.pipeline.handle(msg({ isMod: true, userId: "m1", user: "Mod", text: "!mascote olha www.site.com" }));
  await flush();
  ctx.pipeline.handle(msg({ isBroadcaster: true, userId: "b1", user: "Dono", text: "!mascote olha www.site.com" }));
  await flush();
  assert.equal(ctx.askCalls.length, 2);
  assert.equal(ctx.pipeline.state().log.some((e) => e.kind === "drop"), false);
});
