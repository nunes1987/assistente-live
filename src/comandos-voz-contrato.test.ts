// Independent contract tests for the voice commands round (docs/decisions/0006-comandos-de-voz.md).
// Fakes only: no real LLM, no real Streamer.bot, no Edge TTS, no browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import { DEFAULT_CONFIG, parseConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { createChatters } from "./chatters.ts";
import type { ChatterDirectory } from "./chatters.ts";
import { createLiveStart } from "./live-start.ts";
import type { LiveStartStore } from "./live-start.ts";
import { createLlm } from "./llm.ts";
import type { LlmChatResult, LlmMessage, ToolDefinition, ToolLlm } from "./llm.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import type { ChatMessage, OverlayMessage, Pipeline } from "./pipeline.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, ServerPipeline, ServerVoice, StartedServer } from "./server.ts";
import { connectStreamerbot } from "./streamerbot.ts";
import { createNoteAppender, createTools } from "./tools.ts";
import type { ToolDeps } from "./tools.ts";
import { createVoice } from "./voice.ts";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(cond: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error("tempo esgotado esperando condição");
    await sleep(10);
  }
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "voz-contrato-"));
}

function makeChatters(): ChatterDirectory {
  return createChatters({ botName: "Mascote", ignoreUsers: ["Ignorado"] });
}

function msg(over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    platform: "twitch",
    userId: "1",
    user: "Fulano",
    text: "oi",
    isMod: false,
    isBroadcaster: false,
    ...over,
  };
}

interface ActionCall {
  name: string;
  args: Record<string, unknown>;
  options?: { customEventResponse?: boolean };
}

function makeTools(
  options: {
    chatters?: ChatterDirectory;
    liveStart?: LiveStartStore;
    now?: () => number;
    voice?: Config["voice"];
    noteDir?: string;
    doActionImpl?: (
      name: string,
      args: Record<string, unknown>,
      opts?: { customEventResponse?: boolean },
    ) => Promise<unknown>;
    postImpl?: (text: string) => Promise<void>;
  } = {},
) {
  const calls: ActionCall[] = [];
  const posts: string[] = [];
  const dir = options.noteDir ?? tempDir();
  const chatters = options.chatters ?? makeChatters();
  const liveStart = options.liveStart ?? createLiveStart(join(dir, ".inicio-live.json"), options.now ?? (() => Date.now()));
  const deps: ToolDeps = {
    voice: options.voice ?? structuredClone(DEFAULT_CONFIG.voice),
    doAction: async (name, args, opts) => {
      calls.push({ name, args, options: opts });
      return options.doActionImpl ? options.doActionImpl(name, args, opts) : { status: "ok" };
    },
    postTwitchChat: async (text) => {
      posts.push(text);
      if (options.postImpl) await options.postImpl(text);
    },
    chatters,
    liveStart,
    appendNote: createNoteAppender(options.noteDir ?? join(dir, "anotacoes")),
    now: options.now,
    log: () => {},
  };
  return { tools: createTools(deps), calls, posts, chatters, liveStart, dir };
}

// ---------------------------------------------------------------- chat never reaches tools

test("chat com gatilho nunca envia tools ao LLM nem dispara ações de ferramenta", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({ choices: [{ message: { content: "[feliz] Beleza!" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const llm = createLlm(config.llm, fakeFetch, () => {});
  const actions: ActionCall[] = [];
  const tools = createTools({
    voice: config.voice,
    doAction: async (name, args, options) => {
      actions.push({ name, args, options });
      return { status: "ok" };
    },
    postTwitchChat: async () => {},
    chatters: makeChatters(),
    liveStart: createLiveStart(join(tempDir(), ".inicio-live.json")),
    appendNote: () => {},
    log: () => {},
  });
  const spoken: OverlayMessage[] = [];
  const pipeline = createPipeline({
    config,
    llm,
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: (m) => spoken.push(m) },
    reply: async (platform, text, user) => {
      actions.push({ name: config.streamerbot.replyActions[platform], args: { message: text, user } });
    },
    getPersona: () => "Você é o Mascote.",
  });
  pipeline.handle(msg({ userId: "v1", user: "Viewer", text: "!mascote clipa isso" }));
  await waitFor(() => actions.length === 1);
  pipeline.handle(msg({ userId: "v2", user: "Outro", text: "!mascote dá timeout no fulano" }));
  await waitFor(() => actions.length === 2);
  await flush();

  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal("tools" in body, false, "pedido do chat não pode conter tools");
    assert.equal(Array.isArray(body.messages), true);
  }
  const toolLike = actions.filter((a) => a.name !== config.streamerbot.replyActions.twitch);
  assert.deepEqual(toolLike, []);
  assert.equal(actions[0].name, "Mascote: Responder Twitch");
  assert.equal(actions[1].name, "Mascote: Responder Twitch");
  assert.equal(tools.definitions.length, 4);
  assert.equal(spoken.filter((m) => m.type === "say").length, 2);
});

test("llm.ask não envia tools e llm.chat sem definições também não", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(JSON.stringify({ choices: [{ message: { content: "[neutro] Oi" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  const llm = createLlm(config.llm, fakeFetch, () => {});
  await llm.ask("sistema", "clipa isso");
  await llm.chat([{ role: "user", content: "clipa isso" }]);
  await llm.chat([{ role: "user", content: "clipa isso" }], []);
  assert.equal(bodies.length, 3);
  for (const body of bodies) assert.equal("tools" in body, false);
});

// ---------------------------------------------------------------- timeout safety

test("dar_timeout: segundos 0, negativo, fracionário, string, enorme ou ausente nunca resulta em 0", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "1", user: "Fulano", login: "fulano" }));
  const t = makeTools({ chatters });
  const cases: Array<[unknown, number]> = [
    [0, 600],
    [-5, 600],
    [1.5, 1],
    ["300", 600],
    [99999999, 1209600],
    [undefined, 600],
  ];
  for (const [segundos, expected] of cases) {
    const args: Record<string, unknown> = { usuario: "Fulano" };
    if (segundos !== undefined) args.segundos = segundos;
    const before = t.calls.length;
    const result = await t.tools.execute("dar_timeout", args);
    assert.equal(result.ok, true, `segundos=${String(segundos)} deveria agir`);
    assert.equal(t.calls.length, before + 1);
    const call = t.calls[t.calls.length - 1];
    assert.equal(call.name, "Mascote: Timeout Twitch");
    assert.equal(call.args.user, "fulano");
    assert.equal(call.args.duration, expected, `segundos=${String(segundos)}`);
    assert.notEqual(call.args.duration, 0);
    assert.equal(call.args.reason, "Pedido do streamer");
  }
});

test("dar_timeout: duração inválida usa o voice.timeoutSeconds configurado, nunca 0", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "1", user: "Fulano", login: "fulano" }));
  const voice = structuredClone(DEFAULT_CONFIG.voice);
  voice.timeoutSeconds = 30;
  const t = makeTools({ chatters, voice });
  for (const segundos of [0, -1, "300", null, Number.NaN]) {
    const r = await t.tools.execute("dar_timeout", { usuario: "Fulano", segundos });
    assert.equal(r.ok, true);
    assert.equal(t.calls[t.calls.length - 1].args.duration, 30);
  }
});

test("dar_timeout: broadcaster, moderador, bot e ignorados são protegidos e nenhuma ação roda", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "b", user: "Dono", login: "dono", isBroadcaster: true }));
  chatters.record(msg({ userId: "m", user: "Moderador", login: "mod", isMod: true }));
  chatters.record(msg({ userId: "r", user: "Ignorado", login: "ignorado" }));
  const t = makeTools({ chatters });
  for (const query of ["Dono", "Moderador", "Mascote", "Ignorado"]) {
    const r = await t.tools.execute("dar_timeout", { usuario: query, segundos: 30 });
    assert.equal(r.ok, false, query);
    assert.equal(r.motivo, "protegido", query);
  }
  assert.equal(t.calls.length, 0);
});

test("dar_timeout: ambíguo e não encontrado não chamam doAction e ambíguo devolve até 3 opções", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "1", user: "João Silva", login: "joao_silva" }));
  chatters.record(msg({ userId: "2", user: "João Pedro", login: "joao_pedro" }));
  chatters.record(msg({ userId: "3", user: "João Souza", login: "joao_souza" }));
  chatters.record(msg({ userId: "4", user: "João Costa", login: "joao_costa" }));
  const t = makeTools({ chatters });
  const ambiguous = await t.tools.execute("dar_timeout", { usuario: "joao", segundos: 30 });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.motivo, "ambiguo");
  assert.equal(Array.isArray(ambiguous.opcoes), true);
  const opcoes = ambiguous.opcoes as string[];
  assert.equal(opcoes.length > 1 && opcoes.length <= 3, true);
  for (const name of opcoes) assert.equal(/^João /.test(name), true);
  assert.equal(t.calls.length, 0);

  const missing = await t.tools.execute("dar_timeout", { usuario: "ninguém_aqui", segundos: 30 });
  assert.equal(missing.ok, false);
  assert.equal(missing.motivo, "nao_encontrado");
  assert.equal(t.calls.length, 0);
});

test("dar_timeout: resolve nome com acento e maiúsculas pelo login", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "1", user: "João", login: "joao_123" }));
  const t = makeTools({ chatters });
  const byName = await t.tools.execute("dar_timeout", { usuario: "JOÃO", segundos: 30 });
  assert.equal(byName.ok, true);
  const byLogin = await t.tools.execute("dar_timeout", { usuario: "JOAO_123", segundos: 30 });
  assert.equal(byLogin.ok, true);
  assert.equal(t.calls.length, 2);
  for (const call of t.calls) assert.equal(call.args.user, "joao_123");
});

test("usuário que só falou no chat sem gatilho (ou com chat mudo) entra na lista recente", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const chatters = makeChatters();
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => null },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "Você é o Mascote.",
    chatters,
  });
  pipeline.handle(msg({ userId: "s1", user: "SemGatilho", text: "só conversando" }));
  await flush();
  pipeline.setMuted(true);
  pipeline.handle(msg({ userId: "s2", user: "Mudo", text: "!mascote oi" }));
  await flush();
  const names = chatters.list().map((c) => c.user);
  assert.equal(names.includes("SemGatilho"), true);
  assert.equal(names.includes("Mudo"), true);
  assert.equal(chatters.list().some((c) => c.user === "Ignorado"), false);
});

test("lista de usuários recentes é limitada a 50 distintos, mais recente primeiro", async () => {
  const chatters = makeChatters();
  for (let i = 0; i < 60; i++) chatters.record(msg({ userId: `u${i}`, user: `User${i}`, login: `user${i}` }));
  const list = chatters.list();
  assert.equal(list.length, 50);
  assert.equal(list[0].user, "User59");
  assert.equal(list.some((c) => c.user === "User0"), false);
  chatters.record(msg({ userId: "u59", user: "User59", login: "user59" }));
  assert.equal(chatters.list().length, 50);
});

// ---------------------------------------------------------------- clip

test("criar_clipe: sucesso com createClipSuccess true/'True'/'true' e URL https posta Clipe: <url> uma vez", async () => {
  const chatters = makeChatters();
  for (const success of [true, "True", "true"]) {
    const t = makeTools({
      chatters,
      doActionImpl: async () => ({
        status: "ok",
        customEventResponseArgs: { createClipSuccess: success, createClipUrl: "https://clips.twitch.tv/AbC" },
      }),
    });
    const r = await t.tools.execute("criar_clipe", { titulo: "  Melhor jogada  " });
    assert.equal(r.ok, true, `success=${String(success)}`);
    assert.equal(r.url, "https://clips.twitch.tv/AbC");
    assert.equal(t.calls.length, 1);
    assert.equal(t.calls[0].name, "Mascote: Clipe");
    assert.deepEqual(t.calls[0].args, { title: "Melhor jogada" });
    assert.deepEqual(t.calls[0].options, { customEventResponse: true });
    assert.deepEqual(t.posts, ["Clipe: https://clips.twitch.tv/AbC"]);
  }
});

test("criar_clipe: título padrão e limite de 100 caracteres", async () => {
  const impl = async () => ({
    status: "ok",
    customEventResponseArgs: { createClipSuccess: true, createClipUrl: "https://clips.twitch.tv/X" },
  });
  const t1 = makeTools({ doActionImpl: impl });
  await t1.tools.execute("criar_clipe", {});
  assert.equal(t1.calls[0].args.title, "Momento da live");
  const t2 = makeTools({ doActionImpl: impl });
  await t2.tools.execute("criar_clipe", { titulo: "x".repeat(150) });
  assert.equal(String(t2.calls[0].args.title).length, 100);
});

test("criar_clipe: falha, URL http, URL ausente, resposta ausente, rejeição e timeout não postam nada", async () => {
  const failures: Array<() => Promise<unknown>> = [
    async () => ({
      status: "ok",
      customEventResponseArgs: { createClipSuccess: false, createClipUrl: "https://clips.twitch.tv/AbC" },
    }),
    async () => ({
      status: "ok",
      customEventResponseArgs: { createClipSuccess: true, createClipUrl: "http://clips.twitch.tv/AbC" },
    }),
    async () => ({ status: "ok", customEventResponseArgs: { createClipSuccess: true } }),
    async () => ({ status: "ok" }),
    async () => {
      throw new Error("Request failed");
    },
    async () => {
      throw new Error("Timed out waiting for Custom Event");
    },
  ];
  for (const impl of failures) {
    const t = makeTools({ doActionImpl: impl });
    const r = await t.tools.execute("criar_clipe", {});
    assert.equal(r.ok, false);
    assert.equal(t.posts.length, 0);
  }
});

test("criar_clipe: falha na ferramenta vira fala de falha, sem postar no chat", async () => {
  const events: string[] = [];
  const t = makeTools({
    doActionImpl: async () => {
      events.push("tool");
      return { status: "ok", customEventResponseArgs: { createClipSuccess: false } };
    },
  });
  const spoken: Array<{ text: string; expression: string }> = [];
  const llm = scriptedLlm([
    { content: "[feliz] Já tô clipando!", toolCalls: [{ id: "c1", name: "criar_clipe", arguments: {} }] },
    new Error("LLM HTTP 500"),
  ]);
  const voice = createVoice({
    llm: llm.impl,
    tools: t.tools,
    getPersona: () => "Você é o Mascote.",
    speak: async (text, expression) => {
      events.push(`speak:${text}`);
      spoken.push({ text, expression });
    },
    record: () => {},
    error: () => {},
  });
  const run = voice.start("cria um clipe");
  assert.ok(run);
  await run;
  assert.equal(t.posts.length, 0);
  assert.equal(spoken.length, 2);
  assert.equal(spoken[1].text.trim() !== "", true);
  assert.notEqual(spoken[1].text, spoken[0].text);
  assert.equal(events[0], "speak:Já tô clipando!");
  assert.equal(events[1], "tool");
});

// ---------------------------------------------------------------- note

test("anotar_momento: linha HH:MM:SS | live HH:MM:SS | nota, arquivo por data local e append", async () => {
  const dir = tempDir();
  const noteDir = join(dir, "anotacoes");
  const start = new Date(2026, 11, 19, 13, 10, 0).getTime();
  let clock = new Date(2026, 11, 19, 14, 33, 45).getTime();
  const liveStart = createLiveStart(join(dir, ".inicio-live.json"), () => clock);
  liveStart.set(start);
  const t = makeTools({ noteDir, liveStart, now: () => clock });
  const r1 = await t.tools.execute("anotar_momento", { nota: "  trolha  " });
  assert.deepEqual(r1, { ok: true, arquivo: "2026-12-19.txt", live: "01:23:45" });
  clock = new Date(2026, 11, 19, 14, 34, 0).getTime();
  const r2 = await t.tools.execute("anotar_momento", { nota: "segunda" });
  assert.deepEqual(r2, { ok: true, arquivo: "2026-12-19.txt", live: "01:24:00" });
  const content = readFileSync(join(noteDir, "2026-12-19.txt"), "utf8");
  assert.equal(content, "14:33:45 | live 01:23:45 | trolha\n14:34:00 | live 01:24:00 | segunda\n");
  assert.equal(existsSync(join(noteDir, "2026-12-20.txt")), false);

  clock = new Date(2026, 11, 20, 0, 0, 7).getTime();
  const r3 = await t.tools.execute("anotar_momento", {});
  assert.deepEqual(r3, { ok: true, arquivo: "2026-12-20.txt", live: "10:50:07" });
  assert.equal(readFileSync(join(noteDir, "2026-12-20.txt"), "utf8"), "00:00:07 | live 10:50:07 | -\n");
});

test("anotar_momento: início desconhecido vira live ?, CR/LF viram espaço, nota longa cortada em 200", async () => {
  const dir = tempDir();
  const noteDir = join(dir, "em branco");
  const clock = new Date(2026, 11, 19, 8, 0, 5).getTime();
  const liveStart = createLiveStart(join(dir, ".inicio-live.json"), () => clock);
  const t = makeTools({ noteDir, liveStart, now: () => clock });
  const r = await t.tools.execute("anotar_momento", { nota: "linha1\r\nlinha2\nlinha3" });
  assert.deepEqual(r, { ok: true, arquivo: "2026-12-19.txt", live: null });
  const lines = readFileSync(join(noteDir, "2026-12-19.txt"), "utf8").split("\n");
  assert.equal(lines[0], "08:00:05 | live ? | linha1 linha2 linha3");
  const long = await t.tools.execute("anotar_momento", { nota: "y".repeat(250) });
  assert.equal(long.ok, true);
  const all = readFileSync(join(noteDir, "2026-12-19.txt"), "utf8").split("\n");
  assert.equal(all[1], `08:00:05 | live ? | ${"y".repeat(200)}`);
});

test("início da live: persiste entre instâncias, ignora mais de 48 h e clear limpa", () => {
  const dir = tempDir();
  const file = join(dir, "anotacoes", ".inicio-live.json");
  const t0 = new Date(2026, 11, 19, 10, 0, 0).getTime();
  let clock = t0;
  const first = createLiveStart(file, () => clock);
  first.set(t0);
  assert.equal(first.get(), t0);

  const second = createLiveStart(file, () => clock + 3600_000);
  assert.equal(second.get(), t0);

  clock = t0 + 48 * 3600_000 + 1;
  assert.equal(first.get(), null);
  const third = createLiveStart(file, () => clock);
  assert.equal(third.get(), null);

  clock = t0;
  first.set(t0);
  first.clear();
  assert.equal(first.get(), null);
  assert.equal(createLiveStart(file, () => clock).get(), null);
});

// ---------------------------------------------------------------- orchestration

type ReplyScript =
  | LlmChatResult
  | Error
  | ((messages: LlmMessage[], tools?: ToolDefinition[]) => LlmChatResult | Promise<LlmChatResult>);

function scriptedLlm(replies: ReplyScript[]) {
  const calls: Array<{ messages: LlmMessage[]; tools: ToolDefinition[] | undefined }> = [];
  const impl: ToolLlm = {
    ask: async () => null,
    chat: async (messages, tools) => {
      calls.push({ messages, tools });
      const next = replies.shift();
      if (next === undefined) throw new Error("sem resposta roteirizada");
      if (next instanceof Error) throw next;
      return typeof next === "function" ? await next(messages, tools) : next;
    },
  };
  return { impl, calls };
}

function makeVoice(options: {
  replies: ReplyScript[];
  tools?: ReturnType<typeof makeTools>;
  chatters?: ChatterDirectory;
}) {
  const t = options.tools ?? makeTools({ chatters: options.chatters });
  const llm = scriptedLlm(options.replies);
  const spoken: Array<{ text: string; expression: string }> = [];
  const recorded: string[] = [];
  const errors: string[] = [];
  const voice = createVoice({
    llm: llm.impl,
    tools: t.tools,
    getPersona: () => "Você é o Mascote.",
    chatters: options.chatters ?? t.chatters,
    speak: async (text, expression) => {
      spoken.push({ text, expression });
    },
    record: (text) => recorded.push(text),
    error: (line) => errors.push(line),
  });
  return { voice, llm, tools: t, spoken, recorded, errors };
}

test("voz: reação falada antes da ferramenta, prompt com persona + regras, segunda chamada sem tools", async () => {
  const events: string[] = [];
  const t = makeTools({
    doActionImpl: async () => {
      events.push("tool:criar_clipe");
      return {
        status: "ok",
        customEventResponseArgs: { createClipSuccess: true, createClipUrl: "https://clips.twitch.tv/Z" },
      };
    },
  });
  const llm = scriptedLlm([
    { content: "[feliz] Já vou!", toolCalls: [{ id: "c1", name: "criar_clipe", arguments: { titulo: "Partida" } }] },
    { content: "[feliz] Clipe criado!", toolCalls: [] },
  ]);
  const spoken: Array<{ text: string; expression: string }> = [];
  const recorded: string[] = [];
  const voice = createVoice({
    llm: llm.impl,
    tools: t.tools,
    getPersona: () => "Você é o Mascote.",
    chatters: t.chatters,
    speak: async (text, expression) => {
      events.push(`speak:${text}`);
      spoken.push({ text, expression });
    },
    record: (text) => recorded.push(text),
    error: () => {},
  });
  const run = voice.start("clipa essa jogada");
  assert.ok(run);
  await run;

  assert.deepEqual(events, ["speak:Já vou!", "tool:criar_clipe", "speak:Clipe criado!"]);
  assert.deepEqual(spoken.map((s) => s.text), ["Já vou!", "Clipe criado!"]);
  assert.equal(llm.calls.length, 2);
  const firstTools = llm.calls[0].tools;
  assert.equal(firstTools?.length, 4);
  assert.deepEqual(firstTools?.map((d) => d.function.name), ["criar_clipe", "dar_timeout", "anotar_momento", "salvar_replay"]);
  const system = llm.calls[0].messages[0] as { role: string; content: string };
  assert.equal(system.role, "system");
  assert.equal(system.content.startsWith("Você é o Mascote.\n\n"), true);
  assert.equal(system.content.includes("Regras fixas da voz"), true);
  const user = llm.calls[0].messages[1] as { role: string; content: string };
  assert.equal(user.role, "user");
  assert.equal(user.content.includes("clipa essa jogada"), true);
  assert.equal(llm.calls[1].tools, undefined);
  const toolMessage = llm.calls[1].messages.find((m) => m.role === "tool") as
    | { role: "tool"; tool_call_id: string; content: string }
    | undefined;
  assert.ok(toolMessage);
  assert.equal(toolMessage.role, "tool");
  assert.deepEqual(JSON.parse(toolMessage.content), { ok: true, url: "https://clips.twitch.tv/Z", chat: true });
  const assistantCall = llm.calls[1].messages.find((m) => m.role === "assistant") as
    | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string }> }
    | undefined;
  assert.ok(assistantCall);
  assert.equal(assistantCall.tool_calls?.[0].id, "c1");
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].includes("clipa essa jogada"), true);
});

test("voz: content null usa a reação fixa de cada ferramenta antes de executar", async () => {
  const cases: Array<{
    name: string;
    args: Record<string, unknown>;
    expected: { text: string; expression: string };
    action: string | null;
  }> = [
    {
      name: "criar_clipe",
      args: {},
      expected: { text: "Já tô clipando!", expression: "feliz" },
      action: "Mascote: Clipe",
    },
    {
      name: "dar_timeout",
      args: { usuario: "Fulano", segundos: 30 },
      expected: { text: "Deixa comigo!", expression: "bravo" },
      action: "Mascote: Timeout Twitch",
    },
    {
      name: "anotar_momento",
      args: { nota: "momento" },
      expected: { text: "Anotando!", expression: "feliz" },
      action: null,
    },
  ];
  for (const c of cases) {
    const chatters = makeChatters();
    chatters.record(msg({ userId: "1", user: "Fulano", login: "fulano" }));
    const h = makeVoice({
      chatters,
      replies: [
        { content: null, toolCalls: [{ id: "x", name: c.name, arguments: c.args }] },
        { content: "[feliz] Pronto!", toolCalls: [] },
      ],
    });
    const run = h.voice.start("faz isso");
    assert.ok(run);
    await run;
    assert.deepEqual(h.spoken[0], c.expected, c.name);
    assert.equal(h.spoken.length, 2, c.name);
    if (c.action === null) {
      assert.equal(h.tools.calls.length, 0);
    } else {
      assert.deepEqual(h.tools.calls.map((x) => x.name), [c.action], c.name);
      assert.equal(h.recorded.length, 1);
    }
  }
});

test("voz: só a primeira de duas chamadas de ferramenta executa; a extra é ignorada e registrada", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "1", user: "Fulano", login: "fulano" }));
  const t = makeTools({
    chatters,
    doActionImpl: async () => ({
      status: "ok",
      customEventResponseArgs: { createClipSuccess: true, createClipUrl: "https://clips.twitch.tv/A" },
    }),
  });
  const h = makeVoice({
    chatters,
    tools: t,
    replies: [
      {
        content: "[feliz] Vou fazer",
        toolCalls: [
          { id: "a", name: "criar_clipe", arguments: {} },
          { id: "b", name: "dar_timeout", arguments: { usuario: "Fulano", segundos: 30 } },
        ],
      },
      { content: "[feliz] Pronto", toolCalls: [] },
    ],
  });
  const run = h.voice.start("clipa e dá timeout no fulano");
  assert.ok(run);
  await run;
  assert.deepEqual(t.calls.map((c) => c.name), ["Mascote: Clipe"]);
  assert.equal(t.calls.some((c) => c.name === "Mascote: Timeout Twitch"), false);
  assert.equal(h.errors.length >= 1, true);
  assert.equal(h.spoken.length, 2);
  assert.equal(t.posts.length, 1);
});

test("voz: segunda chamada falha ou vem vazia → fala linha fixa de resultado montada do resultado", async () => {
  const chatters = makeChatters();
  chatters.record(msg({ userId: "1", user: "Fulano", login: "fulano" }));
  const h1 = makeVoice({
    chatters,
    replies: [
      { content: null, toolCalls: [{ id: "t1", name: "dar_timeout", arguments: { usuario: "Fulano", segundos: 30 } }] },
      new Error("LLM HTTP 500"),
    ],
  });
  const r1 = h1.voice.start("dá timeout de 30 segundos no Fulano");
  assert.ok(r1);
  await r1;
  assert.equal(h1.spoken.length, 2);
  assert.deepEqual(h1.spoken[0], { text: "Deixa comigo!", expression: "bravo" });
  assert.equal(h1.spoken[1].text.includes("Fulano"), true);
  assert.equal(h1.spoken[1].text.includes("30"), true);
  assert.equal(h1.tools.calls.length, 1);
  assert.equal(h1.tools.calls[0].args.duration, 30);

  const h2 = makeVoice({
    replies: [
      { content: "[feliz] Anotando!", toolCalls: [{ id: "n1", name: "anotar_momento", arguments: { nota: "aqui" } }] },
      { content: "[feliz]", toolCalls: [] },
    ],
  });
  const r2 = h2.voice.start("anota aqui");
  assert.ok(r2);
  await r2;
  assert.equal(h2.spoken.length, 2);
  assert.equal(h2.spoken[1].text.trim() !== "", true);
  assert.notEqual(h2.spoken[1].text, h2.spoken[0].text);
});

test("voz: pergunta simples fala uma resposta, sem ferramenta e sem segunda chamada ao LLM", async () => {
  const h = makeVoice({ replies: [{ content: "[pensando] Tudo certo por aqui!", toolCalls: [] }] });
  const run = h.voice.start("como tá a live?");
  assert.ok(run);
  await run;
  assert.deepEqual(h.spoken, [{ text: "Tudo certo por aqui!", expression: "pensando" }]);
  assert.equal(h.llm.calls.length, 1);
  assert.equal(h.llm.calls[0].tools?.length, 4);
  assert.equal(h.tools.calls.length, 0);
  assert.equal(h.recorded.length, 1);
});

test("POST /api/voice: um comando por vez (409 enquanto processa, 202 depois de concluir)", async () => {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const llm: ToolLlm = {
    ask: async () => null,
    chat: async () => {
      await gate;
      return { content: "[feliz] Oi!", toolCalls: [] };
    },
  };
  const t = makeTools();
  const recorded: string[] = [];
  const voice = createVoice({
    llm,
    tools: t.tools,
    getPersona: () => "Você é o Mascote.",
    speak: async () => {},
    record: (text) => recorded.push(text),
  });
  const server = await startServer({
    port: 0,
    pipeline: stubPipeline(),
    admin: makeAdmin(),
    voice: { enabled: () => true, start: (text) => voice.start(text) },
  });
  try {
    const first = await httpRequest(server.port, "/api/voice", jsonPost({ text: "primeiro" }));
    assert.equal(first.status, 202);
    assert.equal(voice.busy(), true);
    const second = await httpRequest(server.port, "/api/voice", jsonPost({ text: "segundo" }));
    assert.equal(second.status, 409);
    assert.equal(typeof (JSON.parse(second.body) as { error?: unknown }).error, "string");
    assert.equal(recorded.length, 0);
    if (release) {
      const go: () => void = release;
      release = null;
      go();
    }
    await waitFor(() => recorded.length === 1 && !voice.busy());
    const third = await httpRequest(server.port, "/api/voice", jsonPost({ text: "terceiro" }));
    assert.equal(third.status, 202);
    await waitFor(() => recorded.length === 2);
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------- server / panel routing

function stubPipeline(): ServerPipeline {
  return {
    handle: () => {},
    setMuted: () => {},
    setAfk: () => {},
    state: () => ({ muted: false, afk: false, log: [] }),
  };
}

function makeAdmin(overrides: Partial<ServerAdmin> = {}): ServerAdmin {
  const config = structuredClone(DEFAULT_CONFIG);
  return {
    configured: () => true,
    streamerbotStatus: () => "connected",
    getConfig: () => ({
      config: structuredClone(config),
      hasApiKey: false,
      apiKeyFromEnv: false,
      searchKeyFromEnv: false,
      configured: true,
    }),
    saveConfig: () => ({ panelUrl: "http://127.0.0.1:3737/panel" }),
    testLlm: async () => ({ ok: false, error: "fake" }),
    getPersona: () => "Você é o Mascote.",
    savePersona: () => {},
    onSaved: () => {},
    ...overrides,
  };
}

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function httpRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          data += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function jsonPost(
  body: unknown,
  headers: Record<string, string> = {},
): { method: string; headers: Record<string, string>; body: string } {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
      ...headers,
    },
    body: payload,
  };
}

test("guardas de /api/voice e /api/voice/listening: 403, 415, 413, 400 e 404 com voz desligada", async () => {
  let enabled = true;
  const starts: string[] = [];
  const voice: ServerVoice = {
    enabled: () => enabled,
    start: (text) => {
      starts.push(text);
      return Promise.resolve();
    },
  };
  const server = await startServer({ port: 0, pipeline: stubPipeline(), admin: makeAdmin(), voice });
  try {
    for (const path of ["/api/voice", "/api/voice/listening"]) {
      const body = path.endsWith("listening") ? { on: true } : { text: "oi" };
      const wrongHost = await httpRequest(server.port, path, jsonPost(body, { Host: "evil.example" }));
      assert.equal(wrongHost.status, 403, path);
      const text = path.endsWith("listening") ? '{"on":true}' : '{"text":"oi"}';
      const notJson = await httpRequest(server.port, path, {
        method: "POST",
        headers: { "Content-Type": "text/plain", "Content-Length": String(Buffer.byteLength(text)) },
        body: text,
      });
      assert.equal(notJson.status, 415, path);
      const big = JSON.stringify(
        path.endsWith("listening") ? { on: true, pad: "a".repeat(17 * 1024) } : { text: "a".repeat(17 * 1024) },
      );
      const tooBig = await httpRequest(server.port, path, jsonPost(big));
      assert.equal(tooBig.status, 413, path);
    }

    for (const text of ["", "   ", "a".repeat(501), 123, null, ["x"], undefined]) {
      const r = await httpRequest(server.port, "/api/voice", jsonPost(text === undefined ? {} : { text }));
      assert.equal(r.status, 400, `text=${JSON.stringify(text)}`);
    }
    for (const on of ["true", 1, null, undefined]) {
      const r = await httpRequest(server.port, "/api/voice/listening", jsonPost(on === undefined ? {} : { on }));
      assert.equal(r.status, 400, `on=${JSON.stringify(on)}`);
    }
    assert.equal(starts.length, 0);

    const okTrimmed = await httpRequest(server.port, "/api/voice", jsonPost({ text: "  oi  " }));
    assert.equal(okTrimmed.status, 202);
    assert.deepEqual(JSON.parse(okTrimmed.body), { ok: true });
    assert.deepEqual(starts, ["oi"]);
    const ok500 = await httpRequest(server.port, "/api/voice", jsonPost({ text: "b".repeat(500) }));
    assert.equal(ok500.status, 202);
    assert.deepEqual(starts.map((s) => s.length), [2, 500]);
    const okListen = await httpRequest(server.port, "/api/voice/listening", jsonPost({ on: true }));
    assert.equal(okListen.status, 200);
    assert.deepEqual(JSON.parse(okListen.body), { ok: true });

    enabled = false;
    const off1 = await httpRequest(server.port, "/api/voice", jsonPost({ text: "oi" }));
    assert.equal(off1.status, 404);
    const off2 = await httpRequest(server.port, "/api/voice/listening", jsonPost({ on: true }));
    assert.equal(off2.status, 404);
    assert.equal(starts.length, 2);
  } finally {
    await server.close();
  }
});

interface FakeBot {
  port: number;
  requests: string[];
  sendEvent(source: string, type: string, data: unknown): void;
  close(): Promise<void>;
}

async function startFakeBot(): Promise<FakeBot> {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const sockets = new Set<WebSocket>();
  const requests: string[] = [];
  wss.on("connection", (ws) => {
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
    ws.on("message", (raw) => {
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      const request = typeof payload.request === "string" ? payload.request : "";
      requests.push(request);
      if (request === "GetInfo") {
        ws.send(
          JSON.stringify({ id: payload.id, status: "ok", info: { name: "FakeBot", version: "1.0.0", source: "fake" } }),
        );
      } else {
        ws.send(JSON.stringify({ id: payload.id, status: "ok" }));
      }
    });
  });
  await once(wss, "listening");
  const port = (wss.address() as AddressInfo).port;
  return {
    port,
    requests,
    sendEvent(source, type, data) {
      const message = JSON.stringify({ event: { source, type }, data });
      for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.send(message);
    },
    async close() {
      for (const ws of sockets) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

test("roteamento: Raw.Action exato manda listen só ao painel mais recente; overlay recebe listening e nunca listen", async () => {
  const bot = await startFakeBot();
  const startIso = "2026-12-19T11:00:00.000Z";
  // Relógio fixo: a data de teste envelhece; get() descarta inícios com mais de 48h.
  const liveStart = createLiveStart(join(tempDir(), "anotacoes", ".inicio-live.json"), () => Date.parse(startIso) + 60_000);
  const server = await startServer({
    port: 0,
    pipeline: stubPipeline(),
    admin: makeAdmin(),
    voice: { enabled: () => true, start: () => Promise.resolve() },
  });
  const sbConfig = structuredClone(DEFAULT_CONFIG.streamerbot);
  sbConfig.port = bot.port;
  const conn = connectStreamerbot(sbConfig, () => {}, () => {}, {
    listenAction: "Mascote: Ouvir",
    onListen: () => {
      server.listen();
    },
    onStreamStart: (startedAt) => liveStart.set(startedAt),
    onStreamOffline: () => liveStart.clear(),
  });
  const base = `ws://127.0.0.1:${server.port}/ws`;
  const opened: Array<{ ws: WebSocket; messages: Array<Record<string, unknown>> }> = [];
  async function open(url: string) {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (raw) => messages.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await once(ws, "open");
    const entry = { ws, messages };
    opened.push(entry);
    return entry;
  }
  const listens = (m: Array<Record<string, unknown>>) => m.filter((x) => x.type === "listen").length;
  try {
    await waitFor(() => conn.status() === "connected");
    const panel1 = await open(`${base}?client=panel`);
    const panel2 = await open(`${base}?client=panel`);
    const overlay = await open(base);
    const other = await open(`${base}?client=outro`);

    bot.sendEvent("Raw", "Action", { id: "1", actionId: "a", name: "Mascote: Responder Twitch", arguments: {}, user: null });
    bot.sendEvent("Raw", "Action", { id: "2", actionId: "a", name: "mascote: ouvir", arguments: {}, user: null });
    bot.sendEvent("Raw", "Action", { id: "3", actionId: "a", name: "Mascote: Ouvir 2", arguments: {}, user: null });
    bot.sendEvent("Raw", "Action", { id: "4", actionId: "a", name: "Mascote: Ouvir", arguments: {}, user: null });
    await waitFor(() => panel2.messages.length === 1);
    await sleep(80);
    assert.deepEqual(panel2.messages, [{ type: "listen" }]);
    assert.equal(panel1.messages.length, 0);
    assert.equal(overlay.messages.length, 0);
    assert.equal(other.messages.length, 0);

    panel2.ws.close();
    await once(panel2.ws, "close");
    await sleep(30);
    bot.sendEvent("Raw", "Action", { id: "5", actionId: "a", name: "Mascote: Ouvir", arguments: {}, user: null });
    await waitFor(() => listens(panel1.messages) === 1);
    await sleep(80);
    assert.deepEqual(panel1.messages, [{ type: "listen" }]);
    assert.equal(listens(overlay.messages), 0);
    assert.equal(listens(other.messages), 0);

    const on = await httpRequest(server.port, "/api/voice/listening", jsonPost({ on: true }));
    assert.equal(on.status, 200);
    await waitFor(() => overlay.messages.some((m) => m.type === "listening" && m.on === true));
    const off = await httpRequest(server.port, "/api/voice/listening", jsonPost({ on: false }));
    assert.equal(off.status, 200);
    await waitFor(() => overlay.messages.some((m) => m.type === "listening" && m.on === false));
    assert.deepEqual(overlay.messages, [
      { type: "listening", on: true },
      { type: "listening", on: false },
    ]);
    assert.equal(panel1.messages.some((m) => m.type === "listening"), false);

    bot.sendEvent("Twitch", "StreamOnline", { startedAt: startIso });
    await waitFor(() => liveStart.get() === Date.parse(startIso));
    bot.sendEvent("Twitch", "StreamOffline", {});
    await waitFor(() => liveStart.get() === null);
  } finally {
    for (const e of opened) e.ws.terminate();
    await conn.disconnect();
    await bot.close();
    await server.close();
  }
});

// ---------------------------------------------------------------- config voice

test("config voice: padrões completos", () => {
  const cfg = parseConfig({});
  assert.deepEqual(cfg.voice, {
    enabled: true,
    listenAction: "Mascote: Ouvir",
    clipAction: "Mascote: Clipe",
    timeoutActions: {
      twitch: "Mascote: Timeout Twitch",
      youtube: "Mascote: Timeout YouTube",
      kick: "Mascote: Timeout Kick",
    },
    timeoutSeconds: 600,
    sceneAction: "Mascote: Trocar Cena",
    scenes: [],
    sourceAction: "Mascote: Mutar Fonte",
    sources: [],
    replayAction: "Mascote: Salvar Replay",
  });
  assert.deepEqual(cfg.voice, DEFAULT_CONFIG.voice);
});

test("config voice: limites de timeoutSeconds (1 e 1209600 aceitos; 0, 1209601 e 1.5 rejeitados citando voice.timeoutSeconds)", () => {
  assert.equal(parseConfig({ voice: { timeoutSeconds: 1 } }).voice.timeoutSeconds, 1);
  assert.equal(parseConfig({ voice: { timeoutSeconds: 1209600 } }).voice.timeoutSeconds, 1209600);
  for (const bad of [0, 1209601, 1.5, -1, "600"]) {
    assert.throws(() => parseConfig({ voice: { timeoutSeconds: bad } }), /voice\.timeoutSeconds/, String(bad));
  }
});

test("config voice: nomes de ação vazios rejeitados citando voice.<campo>", () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ listenAction: "" }, /voice\.listenAction/],
    [{ listenAction: "   " }, /voice\.listenAction/],
    [{ clipAction: "" }, /voice\.clipAction/],
    [{ timeoutActions: { twitch: "" } }, /voice\.timeoutActions\.twitch/],
    [{ timeoutActions: { youtube: " " } }, /voice\.timeoutActions\.youtube/],
    [{ timeoutActions: { kick: "" } }, /voice\.timeoutActions\.kick/],
    [{ enabled: "true" }, /voice\.enabled/],
  ];
  for (const [voice, pattern] of cases) {
    assert.throws(() => parseConfig({ voice }), pattern, JSON.stringify(voice));
  }
});

test("config voice: mesclagem parcial preserva os outros padrões", () => {
  const cfg = parseConfig({ voice: { timeoutActions: { twitch: "Outro Timeout" }, timeoutSeconds: 30 } });
  assert.equal(cfg.voice.timeoutActions.twitch, "Outro Timeout");
  assert.equal(cfg.voice.timeoutActions.youtube, "Mascote: Timeout YouTube");
  assert.equal(cfg.voice.timeoutActions.kick, "Mascote: Timeout Kick");
  assert.equal(cfg.voice.listenAction, "Mascote: Ouvir");
  assert.equal(cfg.voice.clipAction, "Mascote: Clipe");
  assert.equal(cfg.voice.enabled, true);
  assert.equal(cfg.voice.timeoutSeconds, 30);
});

// ---------------------------------------------------------------- removed test page

test("página temporária de teste de voz removida; iniciar.bat sem teste-voz e com CRLF; .gitignore ignora anotacoes/", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.equal(existsSync(join(root, "overlay", "teste-voz.html")), false);
  const bat = readFileSync(join(root, "iniciar.bat"), "utf8");
  assert.equal(bat.toLowerCase().includes("teste-voz"), false);
  assert.equal(bat.includes("\r\n"), true);
  assert.equal(/(?<!\r)\n/.test(bat), false);
  const gitignore = readFileSync(join(root, ".gitignore"), "utf8");
  assert.equal(gitignore.split(/\r?\n/).some((line) => line.trim() === "anotacoes/"), true);
});
