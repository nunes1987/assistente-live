import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { DEFAULT_CONFIG, loadConfigOrDefault, parseConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, StartedServer } from "./server.ts";
import { connectStreamerbot } from "./streamerbot.ts";
import type { StreamerbotConnection } from "./streamerbot.ts";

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
        res.on("data", (chunk) => {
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

function postJson(port: number, path: string, value: unknown, headers: Record<string, string> = {}): Promise<HttpResult> {
  return httpRequest(port, path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(value),
  });
}

function makeAdmin(overrides: Partial<ServerAdmin> = {}): ServerAdmin {
  const config = structuredClone(DEFAULT_CONFIG);
  config.llm.apiKey = "sk-FAKE-STATE-SECRET";
  config.obs.password = "obs-FAKE-STATE-SECRET";
  return {
    configured: () => true,
    streamerbotStatus: () => "connected",
    getConfig: () => ({
      config,
      hasApiKey: true,
      hasObsPassword: true,
      apiKeyFromEnv: false,
      searchKeyFromEnv: false,
      configured: true,
    }),
    saveConfig: () => ({ panelUrl: "http://127.0.0.1:3941/panel" }),
    testLlm: async () => ({ ok: true, text: "Oi!", expression: "feliz" }),
    getPersona: () => "",
    savePersona: () => {},
    onSaved: () => {},
    ...overrides,
  };
}

async function startTestServer(admin?: ServerAdmin): Promise<{ server: StartedServer; port: number }> {
  const config = structuredClone(DEFAULT_CONFIG);
  let server: StartedServer | null = null;
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => ({ text: "Oi", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: (msg) => server?.broadcast(msg) },
    reply: async () => {},
    getPersona: () => "",
    now: () => 0,
    setTimer: () => 0,
  });
  server = await startServer({ port: 0, pipeline, admin });
  return { server, port: server.port };
}

async function openSocket(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const APP_PATH = fileURLToPath(new URL("./app.ts", import.meta.url));

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

interface RunningApp {
  port: number;
  child: ChildProcess;
  exit: Promise<number | null>;
  stdout(): string;
  stderr(): string;
  stop(): Promise<void>;
}

async function spawnApp(config: Config): Promise<RunningApp> {
  const dir = mkdtempSync(join(tmpdir(), "al-leitura-app-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify(config, null, 2), "utf8");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.LLM_API_KEY;
  delete env.TAVILY_API_KEY;
  const child = spawn(process.execPath, [APP_PATH], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    out += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    err += chunk.toString("utf8");
  });
  const exit = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  const deadline = Date.now() + 15000;
  let port: number | null = null;
  while (Date.now() < deadline) {
    const match = out.match(/Painel:\s*(https?:\/\/\S+)/);
    if (match) {
      port = Number(new URL(match[1]).port);
      break;
    }
    if (child.exitCode !== null) break;
    await delay(25);
  }
  if (port === null) {
    if (child.exitCode === null) child.kill();
    await waitFor(exit, 2000, "app não saiu").catch(() => {});
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`app não anunciou o painel: stdout=${out} stderr=${err}`);
  }
  return {
    port,
    child,
    exit,
    stdout: () => out,
    stderr: () => err,
    async stop() {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
          await waitFor(exit, 3000, "app não saiu").catch(() => {});
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

interface FakeStreamerbot {
  port: number;
  actions: string[];
  doActions: Array<{ action?: { name?: string; id?: string }; args?: Record<string, unknown> }>;
  failDoAction: boolean;
  dropClients(): void;
  close(): Promise<void>;
}

async function startFakeStreamerbot(initialActions: string[] = []): Promise<FakeStreamerbot> {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(wss, "listening");
  const address = wss.address();
  if (address === null || typeof address === "string") throw new Error("fake Streamer.bot sem porta");
  const state: FakeStreamerbot = {
    port: address.port,
    actions: [...initialActions],
    doActions: [],
    failDoAction: false,
    dropClients: () => {
      for (const client of wss.clients) client.terminate();
    },
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
  wss.on("connection", (ws) => {
    ws.on("message", (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const send = (payload: Record<string, unknown>) => ws.send(JSON.stringify({ id: msg.id, ...payload }));
      switch (msg.request) {
        case "GetInfo":
          send({ status: "ok", info: { instanceId: "fake-instance", name: "Streamer.bot", version: "0.2.5" } });
          break;
        case "GetEvents":
          send({ status: "ok", events: {} });
          break;
        case "Subscribe":
          send({ status: "ok", events: {} });
          break;
        case "GetActions":
          send({
            status: "ok",
            actions: state.actions.map((name, index) => ({ id: `action-${index}`, name })),
            count: state.actions.length,
          });
          break;
        case "DoAction":
          state.doActions.push({
            action: msg.action as { name?: string; id?: string } | undefined,
            args: msg.args as Record<string, unknown> | undefined,
          });
          if (state.failDoAction) send({ status: "error", error: "boom" });
          else send({ status: "ok" });
          break;
        default:
          send({ status: "ok" });
      }
    });
  });
  return state;
}

async function connectFake(port: number): Promise<{ connection: StreamerbotConnection; lines: string[] }> {
  const lines: string[] = [];
  const config: Config["streamerbot"] = {
    enabled: true,
    host: "127.0.0.1",
    port,
    endpoint: "/",
    replyActions: {
      twitch: "Mascote: Responder Twitch",
      youtube: "Mascote: Responder YouTube",
      kick: "Mascote: Responder Kick",
    },
  };
  const connection = connectStreamerbot(
    config,
    () => {},
    (line) => lines.push(line),
  );
  const deadline = Date.now() + 3000;
  while (connection.status() !== "connected" && Date.now() < deadline) await delay(10);
  assert.equal(connection.status(), "connected", `não conectou: ${lines.join(" | ")}`);
  return { connection, lines };
}

test("/api/state adds streamerbotInfo and overlayClients without secrets or changing old keys", async () => {
  const info = {
    status: "connected" as const,
    host: "127.0.0.1",
    port: 8141,
    name: "Streamer.bot",
    version: "0.2.5",
  };
  const admin = makeAdmin({ streamerbotStatus: () => "connected", streamerbotInfo: () => info });
  const { server, port } = await startTestServer(admin);
  const overlay = await openSocket(`ws://127.0.0.1:${port}/ws`);
  const panel = await openSocket(`ws://127.0.0.1:${port}/ws?client=panel`);
  try {
    await delay(20);
    const res = await httpRequest(port, "/api/state");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body) as Record<string, unknown>;
    assert.equal(body.muted, false);
    assert.equal(body.afk, false);
    assert.deepEqual(body.log, []);
    assert.equal(body.configured, true);
    assert.equal(body.streamerbot, "connected");
    assert.equal(body.obs, "disabled");
    assert.deepEqual(body.streamerbotInfo, info);
    assert.equal(body.overlayClients, 1);
    assert.ok(!res.body.includes("sk-FAKE-STATE-SECRET"));
    assert.ok(!res.body.includes("obs-FAKE-STATE-SECRET"));

    overlay.close();
    await delay(40);
    const after = JSON.parse((await httpRequest(port, "/api/state")).body) as { overlayClients: number };
    assert.equal(after.overlayClients, 0);
  } finally {
    overlay.terminate();
    panel.terminate();
    await server.close();
  }
});

test("/api/state falls back to streamerbotInfo from the old status when admin has no streamerbotInfo", async () => {
  const admin = makeAdmin({ streamerbotStatus: () => "connecting" });
  const { server, port } = await startTestServer(admin);
  try {
    const body = JSON.parse((await httpRequest(port, "/api/state")).body) as {
      streamerbot: string;
      streamerbotInfo: unknown;
      overlayClients: number;
    };
    assert.equal(body.streamerbot, "connecting");
    assert.deepEqual(body.streamerbotInfo, { status: "connecting", host: "", port: 0 });
    assert.equal(body.overlayClients, 0);
  } finally {
    await server.close();
  }
});

test("connectStreamerbot keeps the last error message from onError", async () => {
  const fake = await startFakeStreamerbot();
  let connection: StreamerbotConnection | null = null;
  try {
    connection = (await connectFake(fake.port)).connection;
    fake.dropClients();
    const deadline = Date.now() + 2000;
    while (connection.info?.().lastError === undefined && Date.now() < deadline) await delay(10);
    const info = connection.info?.() ?? {};
    assert.equal(typeof info.lastError, "string");
    assert.ok((info.lastError ?? "").length > 0);
  } finally {
    await connection?.disconnect();
    await fake.close();
  }
});

test("POST /api/overlay-test transmite o say fixo sem LLM/TTS e devolve overlayClients", async () => {
  const admin = makeAdmin();
  const config = structuredClone(DEFAULT_CONFIG);
  let llmCalls = 0;
  let server: StartedServer | null = null;
  const pipeline = createPipeline({
    config,
    llm: {
      ask: async () => {
        llmCalls++;
        return { text: "oi", expression: "feliz" };
      },
    },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: (msg) => server?.broadcast(msg) },
    reply: async () => {},
    getPersona: () => "",
    now: () => 0,
    setTimer: () => 0,
  });
  server = await startServer({ port: 0, pipeline, admin });
  const overlay = await openSocket(`ws://127.0.0.1:${server.port}/ws`);
  const overlayReceived: unknown[] = [];
  overlay.on("message", (data) => overlayReceived.push(JSON.parse(String(data))));
  const panel = await openSocket(`ws://127.0.0.1:${server.port}/ws?client=panel`);
  const panelReceived: unknown[] = [];
  panel.on("message", (data) => panelReceived.push(JSON.parse(String(data))));
  try {
    await delay(20);
    const res = await postJson(server.port, "/api/overlay-test", {});
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { overlayClients: 1 });
    await delay(30);
    assert.deepEqual(overlayReceived, [
      {
        type: "say",
        text: "Teste do overlay: se você está vendo isso no OBS, deu certo!",
        expression: "feliz",
      },
    ]);
    assert.deepEqual(panelReceived, []);
    assert.equal(llmCalls, 0);
  } finally {
    overlay.terminate();
    panel.terminate();
    await server.close();
  }
});

test("rotas novas exigem admin, Host valido, JSON e POST; test-reply valida platform e confirm", async () => {
  const admin = makeAdmin({
    checkActions: async () => ({
      connected: false,
      expected: [{ platform: "twitch", name: "A" }],
      missing: ["A"],
      found: [],
      message: "nao conectado",
      similar: [],
    }),
    testReply: async (platform) => ({ ok: true, action: `acao-${platform}` }),
  });
  const { server, port } = await startTestServer(admin);
  try {
    for (const path of ["/api/streamerbot/check-actions", "/api/streamerbot/test-reply", "/api/overlay-test"]) {
      assert.equal((await httpRequest(port, path)).status, 404, `GET ${path}`);
      assert.equal((await postJson(port, path, {}, { Host: "evil.example" })).status, 403, `Host ${path}`);
      const text = await httpRequest(port, path, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "{}",
      });
      assert.equal(text.status, 415, `415 ${path}`);
      const bad = await httpRequest(port, path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{oops",
      });
      assert.equal(bad.status, 400, `400 ${path}`);
    }
    for (const body of [
      { platform: "twitch" },
      { platform: "twitch", confirm: "true" },
      { platform: "tiktok", confirm: true },
      { confirm: true },
      {},
    ]) {
      const res = await postJson(port, "/api/streamerbot/test-reply", body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.ok(typeof (JSON.parse(res.body) as { error?: unknown }).error === "string");
    }
    const check = await postJson(port, "/api/streamerbot/check-actions", {});
    assert.equal(check.status, 200);
    assert.deepEqual(JSON.parse(check.body), {
      connected: false,
      expected: [{ platform: "twitch", name: "A" }],
      missing: ["A"],
      found: [],
      message: "nao conectado",
      similar: [],
    });
    const reply = await postJson(port, "/api/streamerbot/test-reply", { platform: "kick", confirm: true });
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(reply.body), { ok: true, action: "acao-kick" });
  } finally {
    await server.close();
  }
  const noAdmin = await startTestServer(undefined);
  try {
    for (const path of ["/api/streamerbot/check-actions", "/api/streamerbot/test-reply", "/api/overlay-test"]) {
      const res = await postJson(noAdmin.port, path, { platform: "twitch", confirm: true });
      assert.equal(res.status, 404, `sem admin ${path}`);
    }
  } finally {
    await noAdmin.server.close();
  }
});

test("app real: check-actions, test-reply e overlay-test com Streamer.bot falso", async () => {
  const fake = await startFakeStreamerbot([
    "Mascote: Responder Twitch",
    "Mascote: Responder Twitch (Copy)",
    "Mascote: Responder Kick",
    "Mascote: Responder Youtube",
  ]);
  const port = await getFreePort();
  const config = structuredClone(DEFAULT_CONFIG);
  config.server.port = port;
  config.streamerbot.enabled = true;
  config.streamerbot.host = "127.0.0.1";
  config.streamerbot.port = fake.port;
  config.llm.baseUrl = "http://127.0.0.1:9/v1";
  config.llm.apiKey = "";
  config.tts.enabled = false;
  config.voice.enabled = false;
  config.search.enabled = false;
  config.alerts.enabled = false;
  config.memory.enabled = false;
  config.memory.notes = false;
  config.obs.enabled = false;
  const app = await spawnApp(config);
  try {
    let state: Record<string, any> = {};
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      state = JSON.parse((await httpRequest(app.port, "/api/state")).body) as Record<string, any>;
      if (state.streamerbot === "connected") break;
      await delay(25);
    }
    assert.equal(state.streamerbot, "connected");
    assert.equal(state.streamerbotInfo.status, "connected");
    assert.equal(state.streamerbotInfo.host, "127.0.0.1");
    assert.equal(state.streamerbotInfo.port, fake.port);
    assert.equal(state.streamerbotInfo.name, "Streamer.bot");
    assert.equal(state.streamerbotInfo.version, "0.2.5");
    assert.equal("lastError" in state.streamerbotInfo, false);
    assert.equal(typeof state.overlayClients, "number");

    const check = await postJson(app.port, "/api/streamerbot/check-actions", {});
    assert.equal(check.status, 200);
    const checkBody = JSON.parse(check.body) as {
      connected: boolean;
      expected: Array<{ platform: string; name: string }>;
      missing: string[];
      found: string[];
      message: string;
      similar: Array<{ expected: string; found: string }>;
    };
    assert.equal(checkBody.connected, true);
    assert.deepEqual(checkBody.expected, [
      { platform: "twitch", name: "Mascote: Responder Twitch" },
      { platform: "youtube", name: "Mascote: Responder YouTube" },
      { platform: "kick", name: "Mascote: Responder Kick" },
    ]);
    assert.deepEqual(checkBody.missing, ["Mascote: Responder YouTube"]);
    assert.deepEqual(checkBody.found, ["Mascote: Responder Twitch", "Mascote: Responder Kick"]);
    assert.deepEqual(checkBody.similar, [
      { expected: "Mascote: Responder Twitch", found: "Mascote: Responder Twitch (Copy)" },
      { expected: "Mascote: Responder YouTube", found: "Mascote: Responder Youtube" },
    ]);
    assert.ok(checkBody.message.includes("Mascote: Responder YouTube"));

    for (const body of [
      { platform: "twitch" },
      { platform: "twitch", confirm: "true" },
      { platform: "tiktok", confirm: true },
    ]) {
      assert.equal((await postJson(app.port, "/api/streamerbot/test-reply", body)).status, 400, JSON.stringify(body));
    }
    const reply = await postJson(app.port, "/api/streamerbot/test-reply", { platform: "twitch", confirm: true });
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(reply.body), { ok: true, action: "Mascote: Responder Twitch" });
    assert.equal(fake.doActions.length, 1);
    assert.equal(fake.doActions[0].action?.name, "Mascote: Responder Twitch");
    assert.deepEqual(fake.doActions[0].args, {
      message: "Teste do assistente: se você está lendo isso no chat, deu certo!",
      user: "Painel",
    });

    fake.failDoAction = true;
    const failed = await postJson(app.port, "/api/streamerbot/test-reply", { platform: "kick", confirm: true });
    assert.equal(failed.status, 200);
    const failedBody = JSON.parse(failed.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(failedBody.ok, false);
    assert.equal(failedBody.error, "Request failed");
    assert.ok(failedBody.friendly.includes("Streamer.bot"));
    assert.ok(failedBody.friendly.includes("EXATAMENTE"));
    assert.ok(!failed.body.includes("sk-"));

    await fake.close();
    const offDeadline = Date.now() + 5000;
    while (Date.now() < offDeadline) {
      state = JSON.parse((await httpRequest(app.port, "/api/state")).body) as Record<string, any>;
      if (state.streamerbot === "disconnected") break;
      await delay(25);
    }
    assert.equal(state.streamerbot, "disconnected");
    const disconnectedCheck = await postJson(app.port, "/api/streamerbot/check-actions", {});
    const disconnectedBody = JSON.parse(disconnectedCheck.body) as {
      connected: boolean;
      missing: string[];
      found: string[];
      message: string;
      similar: Array<{ expected: string; found: string }>;
    };
    assert.equal(disconnectedBody.connected, false);
    assert.deepEqual(disconnectedBody.missing, [
      "Mascote: Responder Twitch",
      "Mascote: Responder YouTube",
      "Mascote: Responder Kick",
    ]);
    assert.deepEqual(disconnectedBody.found, []);
    assert.deepEqual(disconnectedBody.similar, []);
    assert.ok(disconnectedBody.message.length > 0);
    const disconnectedReply = await postJson(app.port, "/api/streamerbot/test-reply", {
      platform: "twitch",
      confirm: true,
    });
    assert.equal(disconnectedReply.status, 200);
    const disconnectedReplyBody = JSON.parse(disconnectedReply.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(disconnectedReplyBody.ok, false);
    assert.ok(disconnectedReplyBody.error.length > 0);
    assert.ok(disconnectedReplyBody.friendly.length > 0);
  } finally {
    await app.stop();
    await fake.close().catch(() => {});
  }
});

test("primeira execucao sem config.json desliga os 8 opcionais; arquivo existente mantem a mesclagem atual", () => {
  const previousTavily = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  const dir = mkdtempSync(join(tmpdir(), "al-first-run-"));
  try {
    const missing = join(dir, "config.json");
    const first = loadConfigOrDefault(missing);
    assert.equal(first.configured, false);
    assert.equal(first.config.tts.enabled, false);
    assert.equal(first.config.voice.enabled, false);
    assert.equal(first.config.search.enabled, false);
    assert.equal(first.config.alerts.enabled, false);
    assert.equal(first.config.memory.enabled, false);
    assert.equal(first.config.memory.notes, false);
    assert.equal(first.config.spontaneous.enabled, false);
    assert.equal(first.config.obs.enabled, false);
    assert.equal(first.config.bot.name, DEFAULT_CONFIG.bot.name);
    assert.equal(DEFAULT_CONFIG.tts.enabled, true);
    assert.equal(DEFAULT_CONFIG.voice.enabled, true);
    assert.equal(DEFAULT_CONFIG.search.enabled, true);
    assert.equal(DEFAULT_CONFIG.alerts.enabled, true);
    assert.equal(DEFAULT_CONFIG.memory.enabled, true);
    assert.equal(DEFAULT_CONFIG.memory.notes, true);

    const existing = join(dir, "existente.json");
    writeFileSync(existing, JSON.stringify({ server: { port: 4001 } }), "utf8");
    const loaded = loadConfigOrDefault(existing);
    assert.equal(loaded.configured, true);
    assert.equal(loaded.config.server.port, 4001);
    assert.equal(loaded.config.tts.enabled, true);
    assert.equal(loaded.config.voice.enabled, true);
    assert.equal(loaded.config.search.enabled, true);
    assert.equal(loaded.config.alerts.enabled, true);
    assert.equal(loaded.config.memory.enabled, true);
    assert.equal(loaded.config.memory.notes, true);
    assert.equal(loaded.config.spontaneous.enabled, false);
    assert.equal(loaded.config.obs.enabled, false);
    assert.deepEqual(loaded.config, parseConfig({ server: { port: 4001 } }));

    const example = parseConfig(
      JSON.parse(readFileSync(new URL("../config.example.json", import.meta.url), "utf8")),
    );
    assert.equal(example.tts.enabled, false);
    assert.equal(example.voice.enabled, false);
    assert.equal(example.search.enabled, false);
    assert.equal(example.alerts.enabled, false);
    assert.equal(example.memory.enabled, false);
    assert.equal(example.memory.notes, false);
    assert.equal(example.spontaneous.enabled, false);
    assert.equal(example.obs.enabled, false);
  } finally {
    if (previousTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previousTavily;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/llm-test adds friendly on failures using the configured model", async () => {
  const admin = makeAdmin({
    testLlm: async () => ({ ok: false, error: "LLM HTTP 404" }),
  });
  const { server, port } = await startTestServer(admin);
  try {
    const res = await postJson(port, "/api/llm-test", {});
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(body.ok, false);
    assert.equal(body.error, "LLM HTTP 404");
    assert.ok(body.friendly.includes("qwen3:4b"));
    assert.ok(body.friendly.includes("ollama pull qwen3:4b"));
  } finally {
    await server.close();
  }

  const throwing = makeAdmin({
    testLlm: async () => {
      throw new Error("fetch failed");
    },
  });
  const second = await startTestServer(throwing);
  try {
    const res = await postJson(second.port, "/api/llm-test", {});
    const body = JSON.parse(res.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(body.ok, false);
    assert.equal(body.error, "fetch failed");
    assert.ok(body.friendly.includes("http://127.0.0.1:11434/v1"));
  } finally {
    await second.server.close();
  }
});

test("pipeline adds hint on error log entries only when friendlyError changes the text", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  let mode = "fetch";
  const pipeline = createPipeline({
    config,
    llm: {
      ask: async () => {
        throw new Error(mode === "fetch" ? "fetch failed" : "boom");
      },
    },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "",
    now: () => 0,
    setTimer: () => 0,
  });
  pipeline.handle({
    platform: "twitch",
    userId: "u1",
    user: "Ana",
    text: "!mascote oi",
    isMod: false,
    isBroadcaster: false,
  });
  const deadline = Date.now() + 2000;
  while (!pipeline.state().log.some((entry) => entry.kind === "error") && Date.now() < deadline) await delay(5);
  const first = pipeline.state().log.find((entry) => entry.kind === "error");
  assert.ok(first);
  assert.equal(first.text, "fetch failed");
  assert.ok(first.hint?.includes("http://127.0.0.1:11434/v1"));
  assert.ok(first.hint?.includes("Ollama"));

  mode = "boom";
  pipeline.handle({
    platform: "twitch",
    userId: "u2",
    user: "Bia",
    text: "!mascote oi",
    isMod: false,
    isBroadcaster: false,
  });
  const deadline2 = Date.now() + 2000;
  while (pipeline.state().log.filter((entry) => entry.kind === "error").length < 2 && Date.now() < deadline2) {
    await delay(5);
  }
  const errors = pipeline.state().log.filter((entry) => entry.kind === "error");
  assert.equal(errors.length, 2);
  assert.equal(errors[1].text, "boom");
  assert.equal(errors[1].hint, undefined);
});

test("pipeline redige segredo no texto cru de entradas de erro sem mudar mensagens simples", async () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  const segredo = "sk-HOSTILE-PIPELINE-1234567890";
  const pipeline = createPipeline({
    config,
    llm: {
      ask: async () => {
        throw new Error(`falha Authorization: Bearer ${segredo}`);
      },
    },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "",
    now: () => 0,
    setTimer: () => 0,
  });
  pipeline.handle({
    platform: "twitch",
    userId: "u1",
    user: "Ana",
    text: "!mascote oi",
    isMod: false,
    isBroadcaster: false,
  });
  const deadline = Date.now() + 2000;
  while (!pipeline.state().log.some((entry) => entry.kind === "error") && Date.now() < deadline) await delay(5);
  const entry = pipeline.state().log.find((e) => e.kind === "error");
  assert.ok(entry);
  assert.ok(entry.text.includes("[oculto]"), entry.text);
  assert.ok(!entry.text.includes(segredo), entry.text);
  assert.ok(!/bearer/i.test(entry.text), entry.text);
  assert.ok(entry.hint === undefined || !entry.hint.includes(segredo), entry.hint);
  assert.equal(entry.text, "falha [oculto]");
});

test("rotas test-reply e llm-test redigem chave tvly no campo error cru", async () => {
  const segredo = "tvly-FAKE-HOSTILE-ROUTE-123456";
  const hostil = `Request failed: Authorization: Bearer ${segredo}`;
  const admin = makeAdmin({
    testReply: async () => {
      throw new Error(hostil);
    },
    testLlm: async () => ({ ok: false, error: hostil }),
  });
  const { server, port } = await startTestServer(admin);
  try {
    const reply = await postJson(port, "/api/streamerbot/test-reply", { platform: "twitch", confirm: true });
    assert.equal(reply.status, 200);
    assert.ok(!reply.body.includes(segredo), reply.body);
    const replyBody = JSON.parse(reply.body) as { ok: boolean; error: string };
    assert.equal(replyBody.ok, false);
    assert.ok(replyBody.error.includes("[oculto]"), replyBody.error);

    const llm = await postJson(port, "/api/llm-test", {});
    assert.equal(llm.status, 200);
    assert.ok(!llm.body.includes(segredo), llm.body);
    const llmBody = JSON.parse(llm.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(llmBody.ok, false);
    assert.ok(llmBody.error.includes("[oculto]"), llmBody.error);
    assert.ok(!llmBody.friendly.includes(segredo), llmBody.friendly);
  } finally {
    await server.close();
  }
});

test("rotas test-reply e llm-test redigem segredo no campo error cru", async () => {
  const segredo = "sk-HOSTILE-ROUTE-1234567890";
  const hostil = `Request failed: Authorization: Bearer ${segredo}`;
  const admin = makeAdmin({
    testReply: async () => {
      throw new Error(hostil);
    },
    testLlm: async () => ({ ok: false, error: hostil }),
  });
  const { server, port } = await startTestServer(admin);
  try {
    const reply = await postJson(port, "/api/streamerbot/test-reply", { platform: "twitch", confirm: true });
    assert.equal(reply.status, 200);
    assert.ok(!reply.body.includes(segredo), reply.body);
    assert.ok(!/bearer/i.test(reply.body), reply.body);
    const replyBody = JSON.parse(reply.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(replyBody.ok, false);
    assert.ok(replyBody.error.includes("[oculto]"), replyBody.error);
    assert.ok(replyBody.friendly.includes("EXATAMENTE"), replyBody.friendly);

    const llm = await postJson(port, "/api/llm-test", {});
    assert.equal(llm.status, 200);
    assert.ok(!llm.body.includes(segredo), llm.body);
    assert.ok(!/bearer/i.test(llm.body), llm.body);
    const llmBody = JSON.parse(llm.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(llmBody.ok, false);
    assert.ok(llmBody.error.includes("[oculto]"), llmBody.error);
    assert.ok(!llmBody.friendly.includes(segredo), llmBody.friendly);
  } finally {
    await server.close();
  }

  const throwing = makeAdmin({
    testLlm: async () => {
      throw new Error(hostil);
    },
  });
  const second = await startTestServer(throwing);
  try {
    const res = await postJson(second.port, "/api/llm-test", {});
    assert.equal(res.status, 200);
    assert.ok(!res.body.includes(segredo), res.body);
    const body = JSON.parse(res.body) as { ok: boolean; error: string; friendly: string };
    assert.equal(body.ok, false);
    assert.ok(body.error.includes("[oculto]"), body.error);
    assert.ok(!body.friendly.includes(segredo), body.friendly);
  } finally {
    await second.server.close();
  }
});

test("app sai com codigo diferente de 75 e mensagem em pt-BR quando a porta esta em uso", async () => {
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
  const address = blocker.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const dir = mkdtempSync(join(tmpdir(), "al-porta-"));
  const config = structuredClone(DEFAULT_CONFIG);
  config.server.port = port;
  config.streamerbot.enabled = false;
  config.llm.baseUrl = "http://127.0.0.1:9/v1";
  writeFileSync(join(dir, "config.json"), JSON.stringify(config, null, 2), "utf8");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.LLM_API_KEY;
  delete env.TAVILY_API_KEY;
  const child = spawn(process.execPath, [APP_PATH], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    err += chunk.toString("utf8");
  });
  const exit = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  try {
    const code = await waitFor(exit, 10000, "app não saiu a tempo");
    assert.notEqual(code, 0);
    assert.notEqual(code, 75);
    assert.ok(
      err.includes(
        `A porta ${port} já está em uso. Feche o outro assistente ou mude server.port no config.json.`,
      ),
      err,
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connectStreamerbot keeps name/version and lastError and lists actions from the fake Streamer.bot", async () => {
  const fake = await startFakeStreamerbot(["Mascote: Responder Twitch", "Outra Ação"]);
  let connection: StreamerbotConnection | null = null;
  try {
    const connected = await connectFake(fake.port);
    connection = connected.connection;
    assert.deepEqual(connection.info?.(), { name: "Streamer.bot", version: "0.2.5" });
    assert.deepEqual(await connection.getActions?.(), ["Mascote: Responder Twitch", "Outra Ação"]);

    await connection.doAction("Mascote: Responder Twitch", { message: "oi", user: "Painel" });
    assert.equal(fake.doActions.length, 1);
    assert.equal(fake.doActions[0].action?.name, "Mascote: Responder Twitch");
    assert.deepEqual(fake.doActions[0].args, { message: "oi", user: "Painel" });

    fake.failDoAction = true;
    await assert.rejects(() => connection!.doAction("Mascote: Responder Twitch", {}), /Request failed/);
  } finally {
    await connection?.disconnect();
    await fake.close();
  }
});
