import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { DEFAULT_CONFIG } from "./config.ts";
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
