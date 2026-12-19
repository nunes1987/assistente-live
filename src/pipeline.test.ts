import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import { createAudioStore } from "./tts.ts";
import type { ChatMessage, OverlayMessage, PipelineDeps } from "./pipeline.ts";
import type { Llm } from "./llm.ts";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    platform: "twitch",
    userId: "u1",
    user: "Viewer",
    text: "!mascote ola",
    isMod: false,
    isBroadcaster: false,
    ...overrides,
  };
}

function makePipeline(overrides: Partial<PipelineDeps> = {}) {
  const broadcasts: OverlayMessage[] = [];
  const replies: Array<{ platform: string; text: string; user: string }> = [];
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  const deps: PipelineDeps = {
    config,
    llm: { ask: async () => ({ text: "Oi!", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: (msg) => broadcasts.push(msg) },
    reply: async (platform, text, user) => {
      replies.push({ platform, text, user });
    },
    now: () => 0,
    getPersona: () => "Você é o Mascote, o assistente simpático e brincalhão da live.",
    ...overrides,
  };
  const pipeline = createPipeline(deps);
  return { pipeline, broadcasts, replies, config, deps };
}

test("happy path broadcasts thinking then say and calls reply once", async () => {
  const { pipeline, broadcasts, replies } = makePipeline();
  pipeline.handle(makeMessage());
  await flush();
  assert.deepEqual(broadcasts, [
    { type: "thinking" },
    { type: "say", text: "Oi!", expression: "feliz" },
  ]);
  assert.deepEqual(replies, [{ platform: "twitch", text: "Oi!", user: "Viewer" }]);
  const { log } = pipeline.state();
  assert.equal(log[0].kind, "in");
  assert.equal(log[log.length - 1].kind, "out");
});

test("platform teste never calls reply", async () => {
  const { pipeline, broadcasts, replies } = makePipeline();
  pipeline.handle(makeMessage({ platform: "teste", userId: "painel", isBroadcaster: true }));
  await flush();
  assert.equal(replies.length, 0);
  assert.equal(broadcasts.length, 2);
  assert.equal(pipeline.state().log.some((e) => e.kind === "out"), true);
});

test("muted drops without broadcast", async () => {
  const { pipeline, broadcasts } = makePipeline();
  pipeline.setMuted(true);
  pipeline.handle(makeMessage());
  await flush();
  assert.equal(broadcasts.length, 0);
  assert.equal(pipeline.state().muted, true);
  const drop = pipeline.state().log.find((e) => e.kind === "drop");
  assert.ok(drop);
  assert.equal(drop?.text, "muted");
});

test("queue_full drops the 4th when maxQueue is 3", async () => {
  let release: (() => void) | null = null;
  const llm: Llm = {
    ask: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { text: "Oi!", expression: "neutro" };
    },
  };
  const { pipeline } = makePipeline({ llm });
  for (let i = 0; i < 4; i++) {
    pipeline.handle(makeMessage({ userId: `u${i}`, user: `Viewer${i}` }));
  }
  const drops = pipeline.state().log.filter((e) => e.kind === "drop");
  assert.equal(drops.length, 1);
  assert.equal(drops[0].text, "queue_full");
  while (release) {
    const r: () => void = release;
    release = null;
    r();
    await flush();
  }
  await flush();
  const outs = pipeline.state().log.filter((e) => e.kind === "out");
  assert.equal(outs.length, 3);
});

test("LLM throw logs error and idle, next job still runs", async () => {
  let calls = 0;
  const llm: Llm = {
    ask: async () => {
      calls++;
      if (calls === 1) throw new Error("LLM HTTP 500");
      return { text: "Segunda", expression: "neutro" };
    },
  };
  const { pipeline, broadcasts } = makePipeline({ llm });
  pipeline.handle(makeMessage({ userId: "a", user: "A" }));
  pipeline.handle(makeMessage({ userId: "b", user: "B" }));
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(broadcasts[0], { type: "thinking" });
  assert.deepEqual(broadcasts[1], { type: "idle" });
  assert.deepEqual(broadcasts[2], { type: "thinking" });
  assert.deepEqual(broadcasts[3], { type: "say", text: "Segunda", expression: "neutro" });
  const errors = pipeline.state().log.filter((e) => e.kind === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].text, "LLM HTTP 500");
});

test("LLM null logs error and idle", async () => {
  const llm: Llm = { ask: async () => null };
  const { pipeline, broadcasts, replies } = makePipeline({ llm });
  pipeline.handle(makeMessage());
  await flush();
  assert.deepEqual(broadcasts, [{ type: "thinking" }, { type: "idle" }]);
  assert.equal(replies.length, 0);
  assert.equal(pipeline.state().log.filter((e) => e.kind === "error").length, 1);
});

test("reply throw does not crash and is logged", async () => {
  const { pipeline } = makePipeline({
    reply: async () => {
      throw new Error("Streamer.bot fora do ar");
    },
  });
  pipeline.handle(makeMessage());
  for (let i = 0; i < 4; i++) await flush();
  const log = pipeline.state().log;
  assert.equal(log.filter((e) => e.kind === "error").length, 1);
  assert.equal(log.filter((e) => e.kind === "out").length, 1);
});

test("output blocklist logs drop output_blocked and idle, no reply", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.blocklist = ["proibido"];
  const { pipeline, broadcasts, replies } = makePipeline({
    config,
    moderation: createModeration(config.moderation, () => 0),
    llm: { ask: async () => ({ text: "texto proibido", expression: "neutro" }) },
  });
  pipeline.handle(makeMessage());
  await flush();
  assert.deepEqual(broadcasts, [{ type: "thinking" }, { type: "idle" }]);
  assert.equal(replies.length, 0);
  const drop = pipeline.state().log.find((e) => e.kind === "drop");
  assert.equal(drop?.text, "output_blocked");
});

test("cooldown is registered at accept time so spam cannot fill the queue", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 30;
  config.moderation.globalCooldownSec = 0;
  let release: (() => void) | null = null;
  const { pipeline } = makePipeline({
    config,
    moderation: createModeration(config.moderation, () => 0),
    llm: {
      ask: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { text: "Oi!", expression: "neutro" };
      },
    },
  });
  pipeline.handle(makeMessage());
  pipeline.handle(makeMessage({ text: "!mascote de novo" }));
  pipeline.handle(makeMessage({ text: "!mascote terceira" }));
  const drops = pipeline.state().log.filter((e) => e.kind === "drop");
  assert.equal(drops.length, 2);
  assert.ok(drops.every((d) => d.text === "user_cooldown"));
  if (release) {
    const r: () => void = release;
    r();
  }
  await flush();
});

test("tts enabled synthesizes with configured preset, stores clip and broadcasts say with audio", async () => {
  const calls: Array<{ text: string; preset: string }> = [];
  const audio = Buffer.from("mp3-fake-bytes");
  const store = createAudioStore();
  const { pipeline, broadcasts } = makePipeline({
    tts: {
      synthesize: async (text, preset) => {
        calls.push({ text, preset });
        return audio;
      },
    },
    audioStore: store,
  });
  pipeline.handle(makeMessage());
  await flush();
  assert.deepEqual(calls, [{ text: "Oi!", preset: "francisca-mascote" }]);
  const say = broadcasts.find((b) => b.type === "say");
  assert.ok(say && say.type === "say");
  const match = /^\/audio\/([0-9a-f-]{36})\.mp3$/.exec(say.audio ?? "");
  assert.ok(match, `audio inesperado: ${String(say.audio)}`);
  assert.deepEqual(store.get(match[1]), audio);
});

test("tts disabled does not synthesize or add audio to say", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.tts.enabled = false;
  let calls = 0;
  const { pipeline, broadcasts } = makePipeline({
    config,
    tts: {
      synthesize: async () => {
        calls++;
        return Buffer.from("x");
      },
    },
    audioStore: createAudioStore(),
  });
  pipeline.handle(makeMessage());
  await flush();
  assert.equal(calls, 0);
  const say = broadcasts.find((b) => b.type === "say");
  assert.ok(say && say.type === "say");
  assert.equal("audio" in say, false);
});

test("tts failure logs error, broadcasts say without audio and still replies", async () => {
  const { pipeline, broadcasts, replies } = makePipeline({
    tts: {
      synthesize: async () => {
        throw new Error("Edge TTS caiu");
      },
    },
    audioStore: createAudioStore(),
  });
  pipeline.handle(makeMessage());
  for (let i = 0; i < 3; i++) await flush();
  assert.deepEqual(broadcasts, [
    { type: "thinking" },
    { type: "say", text: "Oi!", expression: "feliz" },
  ]);
  assert.equal(replies.length, 1);
  const errors = pipeline.state().log.filter((e) => e.kind === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].text, "tts: Edge TTS caiu");
  assert.equal(pipeline.state().log.some((e) => e.kind === "out"), true);
});

test("dropped messages never call synthesize", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.blocklist = ["proibido"];
  let calls = 0;
  const tts = {
    synthesize: async (text: string) => {
      calls++;
      return Buffer.from(text);
    },
  };
  const blockedOutput = makePipeline({
    config,
    moderation: createModeration(config.moderation, () => 0),
    llm: { ask: async () => ({ text: "texto proibido", expression: "neutro" as const }) },
    tts,
    audioStore: createAudioStore(),
  });
  blockedOutput.pipeline.handle(makeMessage());
  await flush();
  assert.equal(calls, 0);

  const blockedInput = makePipeline({
    config,
    moderation: createModeration(config.moderation, () => 0),
    tts,
    audioStore: createAudioStore(),
  });
  blockedInput.pipeline.handle(makeMessage({ text: "!mascote proibido" }));
  const muted = makePipeline({ config, tts, audioStore: createAudioStore() });
  muted.pipeline.setMuted(true);
  muted.pipeline.handle(makeMessage());
  await flush();
  assert.equal(calls, 0);
});

test("ignoreUsers and messages without trigger are ignored without log", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.bot.ignoreUsers = ["BotChat"];
  const { pipeline } = makePipeline({ config });
  pipeline.handle(makeMessage({ user: "botchat" }));
  pipeline.handle(makeMessage({ text: "sem gatilho aqui" }));
  await flush();
  assert.equal(pipeline.state().log.length, 0);
});

test("muting while a job is queued drops it when it starts", async () => {
  let release: (() => void) | null = null;
  const { pipeline, broadcasts } = makePipeline({
    llm: {
      ask: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { text: "Oi!", expression: "neutro" };
      },
    },
  });
  pipeline.handle(makeMessage({ userId: "a", user: "A" }));
  pipeline.handle(makeMessage({ userId: "b", user: "B" }));
  pipeline.setMuted(true);
  if (release) {
    const r: () => void = release;
    r();
  }
  for (let i = 0; i < 6; i++) await flush();
  const drops = pipeline.state().log.filter((e) => e.kind === "drop");
  assert.equal(drops.length, 1);
  assert.equal(drops[0].text, "muted");
  assert.equal(drops[0].user, "B");
  assert.equal(broadcasts.filter((b) => b.type === "thinking").length, 1);
});

test("changing what getPersona returns changes the next LLM call's system prompt", async () => {
  const prompts: string[] = [];
  let persona = "Primeira persona.";
  const { pipeline } = makePipeline({
    getPersona: () => persona,
    llm: {
      ask: async (system) => {
        prompts.push(system);
        return { text: "Oi!", expression: "feliz" };
      },
    },
  });
  pipeline.handle(makeMessage());
  await flush();
  persona = "Segunda persona.";
  pipeline.handle(makeMessage({ text: "!mascote de novo" }));
  await flush();
  assert.equal(prompts.length, 2);
  assert.ok(prompts[0].startsWith("Primeira persona.\n\nRegras fixas:"));
  assert.ok(prompts[0].endsWith("não prometa ações que você não pode fazer."));
  assert.ok(prompts[1].startsWith("Segunda persona.\n\nRegras fixas:"));
  assert.equal(prompts[1].includes("Primeira persona."), false);
  assert.ok(prompts[1].endsWith("não prometa ações que você não pode fazer."));
});

test("speak broadcasts say with TTS audio, never replies and works while muted", async () => {
  const store = createAudioStore();
  const audio = Buffer.from("mp3");
  const { pipeline, broadcasts, replies } = makePipeline({
    tts: { synthesize: async () => audio },
    audioStore: store,
  });
  pipeline.setMuted(true);
  await pipeline.speak("Já tô clipando!", "feliz");
  assert.equal(broadcasts.length, 1);
  const say = broadcasts[0];
  assert.ok(say.type === "say");
  assert.equal(say.text, "Já tô clipando!");
  assert.equal(say.expression, "feliz");
  const match = /^\/audio\/([0-9a-f-]{36})\.mp3$/.exec(say.audio ?? "");
  assert.ok(match, `audio inesperado: ${String(say.audio)}`);
  assert.deepEqual(store.get(match[1]), audio);
  assert.equal(replies.length, 0);
  assert.equal(pipeline.state().log.some((e) => e.kind === "in" || e.kind === "out"), false);
});

test("speak records output_blocked as voice and TTS failure as error", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.blocklist = ["proibido"];
  const blocked = makePipeline({ config, moderation: createModeration(config.moderation, () => 0) });
  await blocked.pipeline.speak("texto proibido", "neutro");
  assert.equal(blocked.broadcasts.length, 0);
  assert.deepEqual(
    blocked.pipeline.state().log.map((e) => [e.kind, e.platform, e.user, e.text]),
    [["voice", "voz", "Streamer", "output_blocked"]],
  );

  const failing = makePipeline({
    tts: {
      synthesize: async () => {
        throw new Error("Edge TTS caiu");
      },
    },
    audioStore: createAudioStore(),
  });
  await failing.pipeline.speak("Oi", "feliz");
  const log = failing.pipeline.state().log;
  assert.equal(log.length, 1);
  assert.equal(log[0].kind, "error");
  assert.equal(log[0].platform, "voz");
  assert.equal(log[0].user, "Streamer");
  assert.equal(log[0].text, "tts: Edge TTS caiu");
  assert.equal(failing.broadcasts.length, 1);
  assert.equal(failing.replies.length, 0);
});
