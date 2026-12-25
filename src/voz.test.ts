import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import WebSocket from "ws";
import { DEFAULT_CONFIG, loadConfigOrDefault, parseConfig, saveConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import type { ChatMessage, OverlayMessage, PipelineDeps } from "./pipeline.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, StartedServer } from "./server.ts";
import { createAudioStore, createTts } from "./tts.ts";

const AUDIO_PATH = /^\/audio\/([0-9a-f-]{36})\.mp3$/;
type SayMessage = Extract<OverlayMessage, { type: "say" }>;

interface RawResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

function httpRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<RawResult> {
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
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function jsonBody(res: RawResult): any {
  return JSON.parse(res.text);
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function settle(ms = 40): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(cond: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error("condição não atingida a tempo");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// put() may return the bare id or the ready URL; both work here.
function audioUrl(putResult: string): string {
  if (AUDIO_PATH.test(putResult)) return putResult;
  return `/audio/${putResult}.mp3`;
}

function audioId(url: string): string {
  const match = AUDIO_PATH.exec(url);
  assert.ok(match, `url de áudio fora do contrato: ${url}`);
  return match[1];
}

function makeOverlayRoot(): string {
  const base = mkdtempSync(join(tmpdir(), "assistente-live-voz-"));
  const root = join(base, "overlay");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><html><body>overlay</body></html>");
  writeFileSync(join(base, "package.json"), '{"secret":true}');
  return root;
}

function makeAdmin(overrides: Partial<ServerAdmin> = {}): { admin: ServerAdmin; state: { savedInput: unknown; savedCalls: number } } {
  const config = structuredClone(DEFAULT_CONFIG);
  config.llm.apiKey = "file-secret-key";
  const state = { savedInput: null as unknown, savedCalls: 0 };
  const admin: ServerAdmin = {
    configured: () => true,
    streamerbotStatus: () => "connected",
    getConfig: () => ({
      config: structuredClone(config),
      hasApiKey: true,
      apiKeyFromEnv: false,
      searchKeyFromEnv: false,
      configured: true,
    }),
    saveConfig: (input) => {
      state.savedInput = input;
      state.savedCalls++;
      return { panelUrl: `http://127.0.0.1:${config.server.port}/panel` };
    },
    testLlm: async () => ({ ok: true, text: "Oi!", expression: "feliz" }),
    testTts: async () => ({ ok: false, error: "tts não configurado no fake" }),
    getPersona: () => "",
    savePersona: () => {},
    onSaved: () => {},
    ...overrides,
  };
  return { admin, state };
}

interface ServerSetupOptions {
  admin?: ServerAdmin;
  audio?: { get(id: string): Buffer | undefined };
  config?: Config;
  tts?: PipelineDeps["tts"];
  audioStore?: PipelineDeps["audioStore"];
  llm?: PipelineDeps["llm"];
}

async function startTestServer(options: ServerSetupOptions = {}) {
  const overlayRoot = makeOverlayRoot();
  const config = options.config ?? structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  const broadcasts: OverlayMessage[] = [];
  const replies: Array<{ platform: string; text: string; user: string }> = [];
  let server: StartedServer | null = null;
  const deps: PipelineDeps = {
    config,
    llm: options.llm ?? { ask: async () => ({ text: "Oi!", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: {
      broadcast: (msg) => {
        broadcasts.push(msg);
        server?.broadcast(msg);
      },
    },
    reply: async (platform, text, user) => {
      replies.push({ platform, text, user });
    },
    getPersona: () => "Você é o Mascote, o assistente simpático e brincalhão da live.",
    now: () => 0,
    ...(options.tts ? { tts: options.tts } : {}),
    ...(options.audioStore ? { audioStore: options.audioStore } : {}),
  };
  const pipeline = createPipeline(deps);
  server = await startServer({ port: 0, pipeline, overlayRoot, admin: options.admin, audio: options.audio });
  return {
    port: server.port,
    broadcasts,
    replies,
    cleanup: async () => {
      await server?.close();
      rmSync(dirname(overlayRoot), { recursive: true, force: true });
    },
  };
}

function makePipeline(overrides: Partial<PipelineDeps> = {}) {
  const config = overrides.config
    ? overrides.config
    : (() => {
        const c = structuredClone(DEFAULT_CONFIG);
        c.moderation.userCooldownSec = 0;
        c.moderation.globalCooldownSec = 0;
        return c;
      })();
  const broadcasts: OverlayMessage[] = [];
  const replies: Array<{ platform: string; text: string; user: string }> = [];
  const deps: PipelineDeps = {
    config,
    llm: { ask: async () => ({ text: "Oi!", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: (msg) => broadcasts.push(msg) },
    reply: async (platform, text, user) => {
      replies.push({ platform, text, user });
    },
    getPersona: () => "Você é o Mascote, o assistente simpático e brincalhão da live.",
    now: () => 0,
    ...overrides,
  };
  const pipeline = createPipeline(deps);
  return { pipeline, broadcasts, replies };
}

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

function sayMessages(broadcasts: OverlayMessage[]): SayMessage[] {
  return broadcasts.filter((m): m is SayMessage => m.type === "say");
}

// ---------------------------------------------------------------------------
// Rota /audio/<uuid>.mp3
// ---------------------------------------------------------------------------

test("GET /audio/<uuid>.mp3 devolve 200, audio/mpeg e os bytes exatos do clipe guardado", async () => {
  const store = createAudioStore();
  const bytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfe, 0x80, 0x7f]);
  const { port, cleanup } = await startTestServer({ audio: store });
  try {
    const url = audioUrl(store.put(bytes));
    assert.match(url, AUDIO_PATH);
    const res = await httpRequest(port, url);
    assert.equal(res.status, 200);
    assert.match(String(res.headers["content-type"]), /^audio\/mpeg\b/);
    assert.ok(res.body.equals(bytes), "os bytes servidos devem ser idênticos aos guardados");
  } finally {
    await cleanup();
  }
});

test("GET /audio: caminhos hostis, ids fora do formato e Host errado são recusados", async () => {
  const store = createAudioStore();
  const bytes = Buffer.from("clipe-valido");
  const url = audioUrl(store.put(bytes));
  const id = audioId(url);
  const { port, cleanup } = await startTestServer({ audio: store });
  try {
    const hostile: Array<[string, string]> = [
      ["uuid desconhecido", `/audio/${randomUUID()}.mp3`],
      ["hex maiúsculo", `/audio/${id.toUpperCase()}.mp3`],
      ["sem .mp3", `/audio/${id}`],
      ["segmento extra", `/audio/${id}.mp3/extra`],
      ["travessia literal", "/audio/../package.json"],
      ["travessia codificada", "/audio/%2e%2e/package.json"],
      ["id de 35 caracteres", `/audio/${id.slice(0, 35)}.mp3`],
      ["id de 37 caracteres", `/audio/${id}a.mp3`],
      ["caractere fora de hex", `/audio/${id.slice(0, 35)}g.mp3`],
      ["sem extensão e com segmento", `/audio/${id}/x.mp3`],
    ];
    for (const [name, path] of hostile) {
      const res = await httpRequest(port, path);
      assert.equal(res.status, 404, `${name} (${path})`);
      assert.ok(!res.text.includes("secret"), `não pode vazar package.json em ${name}`);
    }

    const wrongHost = await httpRequest(port, url, { headers: { Host: "evil.example" } });
    assert.equal(wrongHost.status, 403, "Host errado na rota de áudio deve dar 403");
    const wrongPortHost = await httpRequest(port, url, { headers: { Host: `127.0.0.1:${port + 1}` } });
    assert.equal(wrongPortHost.status, 403);

    const ok = await httpRequest(port, url);
    assert.equal(ok.status, 200, "o caminho válido continua servindo 200");
  } finally {
    await cleanup();
  }
});

test("loja de áudio: o 11º clipe expulsa só o mais antigo (sem erro de um a mais nem a menos)", async () => {
  const store = createAudioStore();
  const { port, cleanup } = await startTestServer({ audio: store });
  try {
    const urls: string[] = [];
    for (let i = 0; i < 10; i++) {
      urls.push(audioUrl(store.put(Buffer.from(`clipe-${i}`))));
    }
    const stillThere = await httpRequest(port, urls[0]);
    assert.equal(stillThere.status, 200, "com 10 clipes, o primeiro ainda existe");
    assert.equal(stillThere.body.toString("utf8"), "clipe-0");

    urls.push(audioUrl(store.put(Buffer.from("clipe-10"))));
    const evicted = await httpRequest(port, urls[0]);
    assert.equal(evicted.status, 404, "o 11º clipe deve expulsar o mais antigo");
    const second = await httpRequest(port, urls[1]);
    assert.equal(second.status, 200, "o segundo mais antigo deve continuar");
    assert.equal(second.body.toString("utf8"), "clipe-1");
    const newest = await httpRequest(port, urls[10]);
    assert.equal(newest.status, 200);
    assert.equal(newest.body.toString("utf8"), "clipe-10");
  } finally {
    await cleanup();
  }
});

// ---------------------------------------------------------------------------
// POST /api/tts-test
// ---------------------------------------------------------------------------

test("POST /api/tts-test ok devolve {ok:true,audio} e a URL do áudio serve 200 com os bytes", async () => {
  const store = createAudioStore();
  const bytes = Buffer.from("amostra-de-voz");
  const calls: Array<string | undefined> = [];
  const fake = makeAdmin({
    testTts: async (preset) => {
      calls.push(preset);
      return { ok: true, audio: audioUrl(store.put(bytes)) };
    },
  });
  const { port, cleanup } = await startTestServer({ admin: fake.admin, audio: store });
  try {
    const res = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "francisca-fofinha" }),
    });
    assert.equal(res.status, 200);
    const body = jsonBody(res);
    assert.equal(body.ok, true);
    assert.match(body.audio, AUDIO_PATH);
    assert.deepEqual(calls, ["francisca-fofinha"], "o preset pedido deve chegar à síntese");
    const audio = await httpRequest(port, body.audio);
    assert.equal(audio.status, 200);
    assert.match(String(audio.headers["content-type"]), /^audio\/mpeg\b/);
    assert.ok(audio.body.equals(bytes));

    const noPreset = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(noPreset.status, 200);
    assert.equal(jsonBody(noPreset).ok, true);
  } finally {
    await cleanup();
  }
});

test("POST /api/tts-test: erro de síntese vira 200 {ok:false,error}", async () => {
  const fake = makeAdmin({
    testTts: async () => ({ ok: false, error: "Edge TTS indisponível" }),
  });
  const { port, cleanup } = await startTestServer({ admin: fake.admin });
  try {
    const res = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(jsonBody(res), { ok: false, error: "Edge TTS indisponível" });
  } finally {
    await cleanup();
  }
});

test("POST /api/tts-test: preset desconhecido ou não textual responde 400 citando tts.preset", async () => {
  const fake = makeAdmin({
    testTts: async () => ({ ok: true, audio: `/audio/${randomUUID()}.mp3` }),
  });
  const { port, cleanup } = await startTestServer({ admin: fake.admin });
  try {
    const unknown = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "voz-inexistente" }),
    });
    assert.equal(unknown.status, 400);
    const unknownBody = jsonBody(unknown);
    assert.ok(typeof unknownBody.error === "string" && unknownBody.error.includes("tts.preset"), unknownBody.error);

    const wrongType = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: 123 }),
    });
    assert.equal(wrongType.status, 400);
    const wrongBody = jsonBody(wrongType);
    assert.ok(typeof wrongBody.error === "string" && wrongBody.error.includes("tts.preset"), wrongBody.error);
  } finally {
    await cleanup();
  }
});

test("POST /api/tts-test: um por vez devolve 409 e libera a vaga depois", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const fake = makeAdmin({
    testTts: async () => {
      calls++;
      await gate;
      return { ok: true, audio: `/audio/${randomUUID()}.mp3` };
    },
  });
  const { port, cleanup } = await startTestServer({ admin: fake.admin });
  try {
    const first = httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await settle(40);
    const second = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(second.status, 409);
    assert.equal(typeof jsonBody(second).error, "string");
    release();
    const firstRes = await first;
    assert.equal(firstRes.status, 200);
    const third = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(third.status, 200);
    assert.equal(calls, 2);
  } finally {
    release();
    await cleanup();
  }
});

test("POST /api/tts-test: text/plain 415, >16 KB 413, Host errado 403 e sem admin 404", async () => {
  const fake = makeAdmin({
    testTts: async () => ({ ok: true, audio: `/audio/${randomUUID()}.mp3` }),
  });
  const { port, cleanup } = await startTestServer({ admin: fake.admin });
  try {
    const textPlain = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    assert.equal(textPlain.status, 415);

    const big = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "francisca-mascote", pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(big.status, 413);

    const badHost = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "evil.example" },
      body: "{}",
    });
    assert.equal(badHost.status, 403);
  } finally {
    await cleanup();
  }

  const noAdmin = await startTestServer();
  try {
    const res = await httpRequest(noAdmin.port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 404);
  } finally {
    await noAdmin.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

test("pipeline com tts habilitado: o say chega no WS com audio e a URL serve os bytes sintetizados", async () => {
  const store = createAudioStore();
  const bytes = Buffer.from("fala-do-mascote");
  const calls: Array<{ text: string; preset: string }> = [];
  const tts = {
    synthesize: async (text: string, preset: string) => {
      calls.push({ text, preset });
      return bytes;
    },
  };
  const { port, cleanup } = await startTestServer({ tts, audioStore: store, audio: store });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const sayPromise = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout esperando say")), 3000);
      ws.on("message", (data) => {
        const msg = JSON.parse(String(data));
        if (msg.type === "say") {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    const res = await httpRequest(port, "/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: "Tester", text: "!mascote oi" }),
    });
    assert.equal(res.status, 202);
    const say = await sayPromise;
    assert.equal(say.text, "Oi!");
    assert.equal(say.expression, "feliz");
    assert.match(say.audio, AUDIO_PATH);
    assert.deepEqual(calls, [{ text: "Oi!", preset: "francisca-mascote" }]);
    const audio = await httpRequest(port, say.audio);
    assert.equal(audio.status, 200);
    assert.match(String(audio.headers["content-type"]), /^audio\/mpeg\b/);
    assert.ok(audio.body.equals(bytes));
  } finally {
    ws.close();
    await cleanup();
  }
});

test("pipeline com tts desabilitado: synthesize nunca é chamado e o WS say tem exatamente o formato antigo", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.tts.enabled = false;
  const store = createAudioStore();
  const calls: string[] = [];
  const tts = {
    synthesize: async (text: string) => {
      calls.push(text);
      return Buffer.from("nao-deveria-existir");
    },
  };
  const { port, replies, cleanup } = await startTestServer({ config, tts, audioStore: store });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const sayPromise = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout esperando say")), 3000);
      ws.on("message", (data) => {
        const msg = JSON.parse(String(data));
        if (msg.type === "say") {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    const res = await httpRequest(port, "/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: "Tester", text: "!mascote oi" }),
    });
    assert.equal(res.status, 202);
    const say = await sayPromise;
    assert.deepEqual(say, { type: "say", text: "Oi!", expression: "feliz" });
    assert.equal("audio" in say, false);
    await settle(40);
    assert.equal(calls.length, 0, "synthesize não pode ser chamado com tts desabilitado");
    assert.equal(replies.length, 0, "/api/test usa a plataforma teste, que nunca chama reply");
  } finally {
    ws.close();
    await cleanup();
  }
});

test("pipeline: erro na síntese cai no fallback (say sem audio, log 'tts:', reply uma vez)", async () => {
  const store = createAudioStore();
  const tts = {
    synthesize: async () => {
      throw new Error("Edge TTS fora do ar");
    },
  };
  const { pipeline, broadcasts, replies } = makePipeline({ tts, audioStore: store });
  pipeline.handle(makeMessage());
  await waitFor(() => sayMessages(broadcasts).length === 1 && replies.length === 1);
  const say = sayMessages(broadcasts)[0];
  assert.deepEqual(say, { type: "say", text: "Oi!", expression: "feliz" });
  assert.equal("audio" in say, false);
  const errors = pipeline.state().log.filter((e) => e.kind === "error");
  assert.equal(errors.length, 1);
  assert.ok(errors[0].text.includes("tts:"), `log de erro deve conter 'tts:': ${errors[0].text}`);
  assert.ok(errors[0].text.includes("Edge TTS fora do ar"));
  assert.equal(replies.length, 1);
  const outs = pipeline.state().log.filter((e) => e.kind === "out");
  assert.equal(outs.length, 1);
});

test("pipeline: síntese que trava além do timeout não trava a fila (say sem audio, log 'tts:', próximo é processado)", async () => {
  const store = createAudioStore();
  let synthCount = 0;
  const tts = createTts((text) => {
    synthCount++;
    if (synthCount === 1) return new Promise<Buffer>(() => {});
    return Promise.resolve(Buffer.from(`audio-${text}`));
  }, 60);
  const { pipeline, broadcasts, replies } = makePipeline({ tts, audioStore: store });
  pipeline.handle(makeMessage({ userId: "a", user: "A", text: "!mascote primeira" }));
  pipeline.handle(makeMessage({ userId: "b", user: "B", text: "!mascote segunda" }));
  await waitFor(() => sayMessages(broadcasts).length === 2 && replies.length === 2, 5000);
  const says = sayMessages(broadcasts);
  assert.equal(says.length, 2);
  assert.equal("audio" in says[0], false, "o say que estourou o timeout deve sair sem audio");
  assert.match(says[1].audio ?? "", AUDIO_PATH, "a fila deve andar e o segundo say ter audio");
  const id = audioId(says[1].audio ?? "");
  assert.equal(store.get(id)?.toString("utf8"), "audio-Oi!");
  const errors = pipeline.state().log.filter((e) => e.kind === "error");
  assert.equal(errors.length, 1);
  assert.ok(errors[0].text.includes("tts:"), `log de erro deve conter 'tts:': ${errors[0].text}`);
  assert.equal(replies.length, 2);
  assert.equal(synthCount, 2);
});

test("pipeline: mensagens descartadas (mudo, cooldown, blocklist) nunca chamam synthesize", async () => {
  {
    const calls: string[] = [];
    const tts = {
      synthesize: async (text: string) => {
        calls.push(text);
        return Buffer.from("x");
      },
    };
    const { pipeline } = makePipeline({ tts, audioStore: createAudioStore() });
    pipeline.setMuted(true);
    pipeline.handle(makeMessage());
    await settle(40);
    await flush();
    assert.equal(calls.length, 0, "mudo não pode chamar synthesize");
  }

  {
    const calls: string[] = [];
    const tts = {
      synthesize: async (text: string) => {
        calls.push(text);
        return Buffer.from("x");
      },
    };
    const config = structuredClone(DEFAULT_CONFIG);
    config.moderation.userCooldownSec = 30;
    config.moderation.globalCooldownSec = 0;
    const { pipeline, replies } = makePipeline({
      config,
      moderation: createModeration(config.moderation, () => 0),
      tts,
      audioStore: createAudioStore(),
    });
    pipeline.handle(makeMessage({ userId: "a", user: "A" }));
    await waitFor(() => calls.length === 1 && replies.length === 1);
    pipeline.handle(makeMessage({ userId: "a", user: "A", text: "!mascote de novo" }));
    await settle(60);
    assert.equal(calls.length, 1, "cooldown não pode chamar synthesize para a mensagem descartada");
    const drops = pipeline.state().log.filter((e) => e.kind === "drop");
    assert.ok(drops.some((d) => d.text === "user_cooldown"));
  }

  {
    const calls: string[] = [];
    const tts = {
      synthesize: async (text: string) => {
        calls.push(text);
        return Buffer.from("x");
      },
    };
    const config = structuredClone(DEFAULT_CONFIG);
    config.moderation.blocklist = ["proibido"];
    const { pipeline, broadcasts } = makePipeline({
      config,
      llm: { ask: async () => ({ text: "texto proibido", expression: "neutro" }) },
      tts,
      audioStore: createAudioStore(),
    });
    pipeline.handle(makeMessage());
    await waitFor(() => broadcasts.some((m) => m.type === "idle"));
    await settle(40);
    assert.equal(calls.length, 0, "blocklist não pode chamar synthesize");
    const drops = pipeline.state().log.filter((e) => e.kind === "drop");
    assert.ok(drops.some((d) => d.text === "output_blocked"));
  }
});

test("pipeline: plataforma teste recebe audio e guarda o clipe, mas não chama reply", async () => {
  const store = createAudioStore();
  const bytes = Buffer.from("fala-teste");
  const tts = { synthesize: async () => bytes };
  const { pipeline, broadcasts, replies } = makePipeline({ tts, audioStore: store });
  pipeline.handle(makeMessage({ platform: "teste", userId: "painel", user: "Painel", isBroadcaster: true }));
  await waitFor(() => sayMessages(broadcasts).length === 1);
  await settle(40);
  const say = sayMessages(broadcasts)[0];
  assert.match(say.audio ?? "", AUDIO_PATH);
  const id = audioId(say.audio ?? "");
  assert.ok(store.get(id)?.equals(bytes), "o clipe deve estar guardado na loja");
  assert.equal(replies.length, 0, "plataforma teste nunca chama reply");
});

// ---------------------------------------------------------------------------
// Módulo TTS (presets fixos, fallback de erro, timeout)
// ---------------------------------------------------------------------------

test("createTts: presets fixos, preset desconhecido, resultado vazio, erro e timeout", async () => {
  const calls: Array<{ text: string; voice: string; rate: string; pitch: string }> = [];
  const tts = createTts(async (text, voice, rate, pitch) => {
    calls.push({ text, voice, rate, pitch });
    return Buffer.from("mp3");
  });
  const out = await tts.synthesize("Oi!", "francisca-mascote");
  assert.equal(out.toString("utf8"), "mp3");
  await tts.synthesize("Oi!", "francisca-fofinha");
  assert.deepEqual(calls, [
    { text: "Oi!", voice: "pt-BR-FranciscaNeural", rate: "+15%", pitch: "+25Hz" },
    { text: "Oi!", voice: "pt-BR-FranciscaNeural", rate: "+25%", pitch: "+50Hz" },
  ]);

  await assert.rejects(() => tts.synthesize("Oi!", "preset-desconhecido"));
  assert.equal(calls.length, 2, "preset desconhecido não deve chamar o sintetizador");

  const empty = createTts(async () => Buffer.alloc(0));
  await assert.rejects(() => empty.synthesize("Oi!", "francisca-mascote"));

  const failing = createTts(async () => {
    throw new Error("boom");
  });
  await assert.rejects(() => failing.synthesize("Oi!", "francisca-mascote"), /boom/);

  const slow = createTts(() => new Promise<Buffer>(() => {}), 30);
  await assert.rejects(() => slow.synthesize("Oi!", "francisca-mascote"));
});

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

test("config: seção tts ausente usa o padrão {enabled:true, preset:'francisca-mascote'}", () => {
  assert.deepEqual(parseConfig({}).tts, { enabled: true, preset: "francisca-mascote" });
  assert.deepEqual(DEFAULT_CONFIG.tts, { enabled: true, preset: "francisca-mascote" });
});

test("config: preset desconhecido é inválido citando tts.preset; enabled não booleano cita tts.enabled", () => {
  assert.throws(
    () => parseConfig({ tts: { preset: "voz-inexistente" } }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes("tts.preset"), `mensagem deve citar tts.preset: ${err.message}`);
      return true;
    },
  );
  assert.throws(
    () => parseConfig({ tts: { enabled: "sim" } }),
    (err: unknown) => err instanceof Error && err.message.includes("tts.enabled"),
  );
  const parsed = parseConfig({ tts: { enabled: false, preset: "francisca-fofinha" } });
  assert.deepEqual(parsed.tts, { enabled: false, preset: "francisca-fofinha" });
});

test("GET /api/config inclui a seção tts", async () => {
  const fake = makeAdmin();
  const config = structuredClone(DEFAULT_CONFIG);
  config.tts = { enabled: false, preset: "francisca-fofinha" };
  config.llm.apiKey = "file-secret-key";
  const admin: ServerAdmin = {
    ...fake.admin,
    getConfig: () => ({
      config: structuredClone(config),
      hasApiKey: true,
      apiKeyFromEnv: false,
      searchKeyFromEnv: false,
      configured: true,
    }),
  };
  const { port, cleanup } = await startTestServer({ admin });
  try {
    const res = await httpRequest(port, "/api/config");
    assert.equal(res.status, 200);
    const body = jsonBody(res);
    assert.deepEqual(body.config.tts, { enabled: false, preset: "francisca-fofinha" });
    assert.ok(!res.text.includes("file-secret-key"), "a chave nunca pode vazar");
  } finally {
    await cleanup();
  }
});

test("POST /api/config grava e devolve a seção tts (round-trip por arquivo real)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-voz-cfg-"));
  const file = join(dir, "config.json");
  const admin: ServerAdmin = {
    configured: () => true,
    streamerbotStatus: () => "connected",
    getConfig: () => {
      const config = loadConfigOrDefault(file).config;
      config.llm.apiKey = "";
      return { config, hasApiKey: false, apiKeyFromEnv: false, searchKeyFromEnv: false, configured: true };
    },
    saveConfig: (input) => {
      saveConfig(file, input, false);
      return { panelUrl: "http://127.0.0.1:4444/panel" };
    },
    testLlm: async () => ({ ok: true, text: "Oi!", expression: "neutro" }),
    getPersona: () => "",
    savePersona: () => {},
    onSaved: () => {},
  };
  const { port, cleanup } = await startTestServer({ admin });
  try {
    const post = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { tts: { enabled: false, preset: "francisca-fofinha" } } }),
    });
    assert.equal(post.status, 200);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(saved.tts, { enabled: false, preset: "francisca-fofinha" });

    const get = await httpRequest(port, "/api/config");
    assert.equal(get.status, 200);
    assert.deepEqual(jsonBody(get).config.tts, { enabled: false, preset: "francisca-fofinha" });

    const invalid = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { tts: { preset: "voz-inexistente" } } }),
    });
    assert.equal(invalid.status, 400);
    const invalidBody = jsonBody(invalid);
    assert.ok(typeof invalidBody.error === "string" && invalidBody.error.includes("tts.preset"), invalidBody.error);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).tts, { enabled: false, preset: "francisca-fofinha" });
  } finally {
    await cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pipeline: reply no chat não espera síntese de TTS terminar, bloqueio impede ambos e erro em reply não quebra overlay", async () => {
  let resolveTts!: (audio: Buffer) => void;
  let ttsStarted = false;
  let replyCalledWhileTtsPending = false;
  const tts = {
    synthesize: () => {
      ttsStarted = true;
      return new Promise<Buffer>((resolve) => {
        resolveTts = resolve;
      });
    },
  };
  const { pipeline, broadcasts, replies } = makePipeline({
    tts,
    audioStore: createAudioStore(),
    reply: async (platform, text, user) => {
      if (ttsStarted && sayMessages(broadcasts).length === 0) replyCalledWhileTtsPending = true;
      replies.push({ platform, text, user });
    },
  });
  pipeline.handle(makeMessage());
  await waitFor(() => replies.length === 1);
  assert.equal(ttsStarted, true);
  assert.equal(replyCalledWhileTtsPending, true, "reply deve rodar antes do TTS resolver");
  assert.equal(sayMessages(broadcasts).length, 0);
  resolveTts(Buffer.from("audio-ok"));
  await waitFor(() => sayMessages(broadcasts).length === 1);
  assert.equal(pipeline.state().log.filter((e) => e.kind === "out").length, 1);

  const blockedConfig = structuredClone(DEFAULT_CONFIG);
  blockedConfig.moderation.userCooldownSec = 0;
  blockedConfig.moderation.globalCooldownSec = 0;
  blockedConfig.moderation.blocklist = ["proibido"];
  let blockedTtsCalls = 0;
  const blocked = makePipeline({
    config: blockedConfig,
    llm: { ask: async () => ({ text: "isso é proibido", expression: "neutro" }) },
    tts: {
      synthesize: async () => {
        blockedTtsCalls++;
        return Buffer.from("x");
      },
    },
    audioStore: createAudioStore(),
  });
  blocked.pipeline.handle(makeMessage());
  await waitFor(() => blocked.broadcasts.some((b) => b.type === "idle"));
  assert.equal(blockedTtsCalls, 0);
  assert.equal(blocked.replies.length, 0);
  assert.ok(blocked.pipeline.state().log.some((e) => e.kind === "drop" && e.text === "output_blocked"));

  const failingReply = makePipeline({
    tts: { synthesize: async () => Buffer.from("audio-ok") },
    audioStore: createAudioStore(),
    reply: async () => {
      throw new Error("chat offline");
    },
  });
  failingReply.pipeline.handle(makeMessage({ userId: "a", user: "A" }));
  failingReply.pipeline.handle(makeMessage({ userId: "b", user: "B" }));
  await waitFor(() => sayMessages(failingReply.broadcasts).length === 2);
  assert.equal(
    failingReply.pipeline.state().log.filter((e) => e.kind === "error" && e.text.includes("chat offline")).length,
    2,
  );
});
