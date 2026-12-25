// Cada parte lê a configuração na hora do uso, para que salvar valha sem recriar nada.
import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { createChatters } from "./chatters.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import type { Config } from "./config.ts";
import { createLlm } from "./llm.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import type { ChatMessage, PipelineDeps } from "./pipeline.ts";
import { createSearchGate } from "./search.ts";
import type { SearchAccess } from "./search.ts";
import { SPONTANEOUS_TICK_MS } from "./spontaneous.ts";
import { connectStreamerbot } from "./streamerbot.ts";
import { createTools } from "./tools.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function msg(text: string, user = "Ana", userId = user): ChatMessage {
  return { platform: "twitch", userId, user, text, isMod: false, isBroadcaster: false };
}

function baseConfig(): Config {
  const config = structuredClone(DEFAULT_CONFIG);
  config.tts.enabled = false;
  config.memory.enabled = false;
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  return config;
}

function harness(config: Config, extra: Partial<PipelineDeps> = {}) {
  let clock = 1_000_000;
  let timers: Array<{ fn: () => void; ms: number }> = [];
  const prompts: string[] = [];
  const replies: string[] = [];
  const llm = {
    ask: async (_system: string, user: string) => {
      prompts.push(user);
      return { text: "resposta direta", expression: "feliz" as const };
    },
    chat: async () => ({
      content: null as string | null,
      toolCalls: [{ id: "c1", name: "pesquisar_web", arguments: { consulta: "x" } }],
    }),
  };
  const deps: PipelineDeps = {
    config,
    llm,
    moderation: createModeration(config.moderation, () => clock),
    overlay: { broadcast: () => {} },
    reply: async (_platform, text) => void replies.push(text),
    getPersona: () => "persona",
    now: () => clock,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  };
  // Descriptors, not spread: a getter in `extra` must stay a getter.
  Object.defineProperties(deps, Object.getOwnPropertyDescriptors(extra));
  const pipeline = createPipeline(deps);
  return {
    pipeline,
    prompts,
    replies,
    llm,
    timers: () => timers,
    advance: (ms: number) => {
      clock += ms;
    },
    fire: () => {
      const due = timers;
      timers = [];
      for (const timer of due) timer.fn();
    },
  };
}

test("llm: baseUrl, chave e sessão são lidas a cada pedido; o que está em andamento fica como saiu", async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  let release = () => {};
  const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    if (calls.length === 1) await new Promise<void>((resolve) => (release = resolve));
    return { ok: true, json: async () => ({ choices: [{ message: { content: "oi" } }] }) };
  }) as unknown as typeof fetch;
  const config = { ...DEFAULT_CONFIG.llm, baseUrl: "http://a.test/v1", apiKey: "chave-a" };
  const llm = createLlm(config, fetchImpl);

  const first = llm.ask("s", "u");
  config.baseUrl = "https://opencode.ai/inference/go/v1/";
  config.apiKey = "";
  release();
  await first;
  await llm.ask("s", "u");
  await llm.ask("s", "u");
  config.baseUrl = "https://opencode.ai/inference/go/v2";
  await llm.ask("s", "u");

  assert.equal(calls[0].url, "http://a.test/v1/chat/completions");
  assert.equal(calls[0].headers.Authorization, "Bearer chave-a");
  assert.equal(calls[1].url, "https://opencode.ai/inference/go/v1/chat/completions");
  assert.equal(calls[1].headers.Authorization, undefined);
  const session = calls[1].headers["x-opencode-session"];
  assert.ok(session);
  assert.equal(calls[2].headers["x-opencode-session"], session, "mesmo endereço, mesma sessão");
  assert.notEqual(calls[3].headers["x-opencode-session"], session);
});

test("moderação: lista de bloqueio trocada vale sem recriar", () => {
  const config = { ...DEFAULT_CONFIG.moderation, blocklist: ["banana"] };
  const moderation = createModeration(config);
  assert.equal(moderation.checkOutput("uma banana").ok, false);
  config.blocklist = ["abacaxi"];
  assert.equal(moderation.checkOutput("uma banana").ok, true);
  assert.equal(moderation.checkOutput("um abacaxi").ok, false);
});

test("chatters: nome do bot e ignorados são lidos ao vivo", () => {
  const bot = { name: "Mascote", ignoreUsers: [] as string[] };
  const chatters = createChatters({
    get botName() {
      return bot.name;
    },
    get ignoreUsers() {
      return bot.ignoreUsers;
    },
  });
  chatters.record(msg("oi", "Bia"));
  bot.ignoreUsers = ["bia"];
  assert.deepEqual(chatters.resolve("bia"), { ok: false, motivo: "protegido" });
  bot.name = "Robo";
  chatters.record(msg("oi", "Robo"));
  assert.equal(chatters.list().some((c) => c.user === "Robo"), false);
});

test("pipeline: usuários ignorados são lidos ao vivo", async () => {
  const config = baseConfig();
  const h = harness(config);
  config.bot.ignoreUsers = ["Ana"];
  h.pipeline.handle(msg("!mascote oi"));
  await tick();
  assert.equal(h.prompts.length, 0);
});

test("pipeline: desligar a pesquisa com perguntas na espera responde sem pesquisa e não perde a vaga", async () => {
  const config = baseConfig();
  let now = 0;
  const gate = createSearchGate(30_000, () => now);
  const access: SearchAccess = { gate, search: async () => ({ ok: false, erro: "indisponivel" }) };
  let enabled = true;
  const h = harness(config, {
    get search() {
      return enabled ? access : undefined;
    },
  });
  gate.mark();
  h.pipeline.handle(msg("!mascote um", "Ana"));
  h.pipeline.handle(msg("!mascote dois", "Bia"));
  await tick();
  enabled = false;
  h.fire();
  await tick();
  h.fire();
  await tick();
  assert.equal(h.prompts.length, 2, "as duas perguntas foram respondidas pelo caminho sem pesquisa");
  assert.equal(h.pipeline.state().log.filter((e) => e.kind === "error").length, 0);

  // Ligada de novo: a espera volta a funcionar.
  enabled = true;
  gate.mark();
  h.pipeline.handle(msg("!mascote tres", "Caio"));
  await tick();
  assert.equal(h.timers().length, 1);
});

test("conversa espontânea: ligar não fala na hora, desligar para e nunca há dois ticks", async () => {
  const config = baseConfig();
  const h = harness(config);
  assert.equal(h.timers().length, 0, "desligada na criação não agenda nada");
  const ask = async () => {
    h.pipeline.handle(msg("alguém sabe o nome do jogo?"));
    h.fire();
    await tick();
  };

  h.advance(3_600_000);
  config.spontaneous.enabled = true;
  h.pipeline.syncSpontaneous();
  h.pipeline.syncSpontaneous();
  assert.deepEqual(h.timers().map((t) => t.ms), [SPONTANEOUS_TICK_MS]);
  await ask();
  assert.equal(h.prompts.length, 0, "não fala assim que liga");
  h.advance(config.spontaneous.intervalMinutes * 60_000);
  await ask();
  assert.equal(h.prompts.length, 1, "fala depois do intervalo");

  // Desliga e liga dentro do mesmo tick: continua um só, sem falar na hora.
  h.advance(3_600_000);
  config.spontaneous.enabled = false;
  h.pipeline.syncSpontaneous();
  config.spontaneous.enabled = true;
  h.pipeline.syncSpontaneous();
  assert.equal(h.timers().length, 1);
  await ask();
  assert.equal(h.prompts.length, 1);

  config.spontaneous.enabled = false;
  h.pipeline.syncSpontaneous();
  h.fire();
  assert.equal(h.timers().length, 0, "desligada para de reagendar");
});

test("ferramentas: a lista acompanha pesquisa, cenas e fontes", () => {
  const voice = structuredClone(DEFAULT_CONFIG.voice);
  let search: SearchAccess | undefined;
  let obsControl:
    | {
        status: () => "ok";
        setScene: (s: string) => Promise<void>;
        setInputMute: (i: string, m: boolean) => Promise<void>;
        saveReplay: () => Promise<void>;
      }
    | undefined;
  const tools = createTools({
    voice,
    get obs() {
      return obsControl;
    },
    doAction: async () => {},
    postTwitchChat: async () => {},
    chatters: createChatters(),
    liveStart: { get: () => null, set: () => {}, clear: () => {} },
    appendNote: () => {},
    get search() {
      return search;
    },
  });
  const names = () => tools.definitions.map((t) => t.function.name);
  assert.ok(!names().includes("pesquisar_web") && !names().includes("trocar_cena") && !names().includes("salvar_replay"));
  search = { gate: createSearchGate(1), search: async () => ({ ok: false, erro: "indisponivel" }) };
  obsControl = {
    status: () => "ok",
    setScene: async () => {},
    setInputMute: async () => {},
    saveReplay: async () => {},
  };
  voice.scenes = ["Jogo"];
  voice.sources = ["Mic"];
  for (const name of ["pesquisar_web", "trocar_cena", "mutar_fonte", "salvar_replay"]) {
    assert.ok(names().includes(name), name);
  }
});

test("pesquisa: o intervalo muda sem esquecer a última pesquisa", () => {
  let now = 0;
  let cooldown = 30_000;
  const gate = createSearchGate(() => cooldown, () => now);
  gate.mark();
  now = 10_000;
  assert.equal(gate.msUntilFree(), 20_000);
  cooldown = 5000;
  assert.equal(gate.isFree(), true);
  cooldown = 60_000;
  assert.equal(gate.msUntilFree(), 50_000);
});

test("streamerbot: a ação de ouvir é lida a cada evento, mesmo começando vazia", async () => {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(wss, "listening");
  const port = (wss.address() as { port: number }).port;
  wss.on("connection", (ws) => {
    ws.on("message", (data) => {
      const request = JSON.parse(String(data)) as { id: string };
      ws.send(
        JSON.stringify({ id: request.id, status: "ok", events: {}, info: { instanceId: "f", name: "SB", version: "1" } }),
      );
    });
  });
  let listenAction = "";
  let heard = 0;
  const connection = connectStreamerbot({ ...DEFAULT_CONFIG.streamerbot, port }, () => {}, () => {}, {
    get listenAction() {
      return listenAction;
    },
    onListen: () => heard++,
  });
  const emit = async (name: string) => {
    for (const client of wss.clients) {
      client.send(JSON.stringify({ event: { source: "Raw", type: "Action" }, data: { name } }));
    }
    await tick();
  };
  try {
    for (let i = 0; i < 300 && connection.status() !== "connected"; i++) await tick();
    await emit("");
    assert.equal(heard, 0, "nome vazio nunca casa");
    listenAction = "Ouvir";
    await emit("Ouvir");
    assert.equal(heard, 1);
  } finally {
    await connection.disconnect();
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});
