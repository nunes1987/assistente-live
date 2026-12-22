import { test } from "node:test";
import assert from "node:assert/strict";
import { connect as netConnect } from "node:net";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { startServer } from "./server.ts";
import type { StartedServer } from "./server.ts";
import { createPipeline } from "./pipeline.ts";
import type { ChatMessage, LogEntry } from "./pipeline.ts";
import { createModeration } from "./moderation.ts";
import type { Llm } from "./llm.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import type { Config } from "./config.ts";

interface ReplyCall {
  platform: string;
  text: string;
  user: string;
}

interface RawResponse {
  status: number;
  head: string;
  body: string;
  raw: string;
}

function rawExchange(port: number, requestText: string): Promise<RawResponse> {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = netConnect({ host: "127.0.0.1", port }, () => socket.write(requestText));
    let data = "";
    let settled = false;
    socket.setTimeout(4000, () => {
      socket.destroy();
      if (!settled) {
        settled = true;
        rejectPromise(new Error("tempo esgotado na conexão crua"));
      }
    });
    const finish = () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const statusMatch = /^HTTP\/\d\.\d (\d{3})/.exec(data);
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      const split = data.indexOf("\r\n\r\n");
      const head = split === -1 ? data : data.slice(0, split);
      const body = split === -1 ? "" : data.slice(split + 4);
      resolvePromise({ status, head, body, raw: data });
    };
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    socket.on("end", finish);
    socket.on("close", finish);
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        rejectPromise(err);
      }
    });
  });
}

function rawRequest(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): string {
  const lines = [`${method} ${path} HTTP/1.1`];
  for (const [key, value] of Object.entries(headers)) lines.push(`${key}: ${value}`);
  if (body !== undefined && headers["Content-Length"] === undefined) {
    lines.push(`Content-Length: ${Buffer.byteLength(body)}`);
  }
  lines.push("Connection: close");
  return `${lines.join("\r\n")}\r\n\r\n${body ?? ""}`;
}

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error("condição não atingida a tempo");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
}

function configWith(moderation: Partial<Config["moderation"]> = {}): Config {
  const cfg = structuredClone(DEFAULT_CONFIG);
  Object.assign(cfg.moderation, moderation);
  return cfg;
}

function assertNoCors(headers: Headers | Record<string, string | string[] | undefined>): void {
  const names =
    headers instanceof Headers
      ? [...headers.keys()]
      : Object.keys(headers).map((key) => key.toLowerCase());
  const cors = names.filter((name) => name.toLowerCase().startsWith("access-control-"));
  assert.deepEqual(cors, [], `cabeçalhos CORS encontrados: ${cors.join(", ")}`);
}

function makeFakePipeline(initialLog: LogEntry[] = []) {
  const handled: ChatMessage[] = [];
  let muted = false;
  let afk = false;
  const log = [...initialLog];
  return {
    handled,
    pipeline: {
      handle(msg: ChatMessage): void {
        handled.push(msg);
      },
      setMuted(value: boolean): void {
        muted = value;
      },
      setAfk(value: boolean): void {
        afk = value;
      },
      state(): { muted: boolean; afk: boolean; log: LogEntry[] } {
        return { muted, afk, log: [...log] };
      },
    },
  };
}

async function startHarness(
  options: { config?: Config; llm?: Llm; overlayRoot?: string } = {},
) {
  const config = options.config ?? configWith({ userCooldownSec: 0, globalCooldownSec: 0 });
  const replies: ReplyCall[] = [];
  const overlayMessages: Array<Record<string, unknown>> = [];
  const llmInputs: Array<{ system: string; user: string }> = [];
  const llm: Llm = options.llm ?? {
    ask: async (system, user) => {
      llmInputs.push({ system, user });
      return { text: "Resposta do mascote", expression: "feliz" };
    },
  };
  let server: StartedServer | null = null;
  const pipeline = createPipeline({
    config,
    llm,
    moderation: createModeration(config.moderation),
    overlay: {
      broadcast: (msg) => {
        overlayMessages.push(msg as unknown as Record<string, unknown>);
        server?.broadcast(msg);
      },
    },
    reply: async (platform, text, user) => {
      replies.push({ platform, text, user });
    },
    getPersona: () => "Você é o Mascote, o assistente simpático e brincalhão da live.",
  });
  server = await startServer({
    port: 0,
    pipeline,
    overlayRoot: options.overlayRoot,
  });
  const started = server;
  const port = started.port;
  const base = `http://127.0.0.1:${port}`;
  return {
    port,
    base,
    server: started,
    pipeline,
    replies,
    overlayMessages,
    llmInputs,
    async close(): Promise<void> {
      await started.close();
    },
  };
}

async function openWs(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: Array<Record<string, unknown>> = [];
  ws.on("message", (data) => {
    messages.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  await new Promise<void>((resolvePromise, rejectPromise) => {
    ws.once("open", () => resolvePromise());
    ws.once("error", rejectPromise);
  });
  return { ws, messages };
}

test("GET /api/state devolve a forma exata { muted, afk, log }", async () => {
  const entry: LogEntry = {
    time: "2026-01-01T00:00:00.000Z",
    kind: "in",
    platform: "twitch",
    user: "Ana",
    text: "!mascote oi",
  };
  const fake = makeFakePipeline([entry]);
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/state`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), [
      "afk",
      "configured",
      "live",
      "log",
      "muted",
      "obs",
      "overlayClients",
      "streamerbot",
      "streamerbotInfo",
    ]);
    assert.equal(body.muted, false);
    assert.equal(body.afk, false);
    assert.deepEqual(body.log, [entry]);
    assert.equal(body.configured, true);
    assert.equal(body.streamerbot, "disabled");
    assert.equal(body.obs, "disabled");
    assert.deepEqual(body.streamerbotInfo, { status: "disabled", host: "", port: 0 });
    assert.equal(body.overlayClients, 0);
    assertNoCors(response.headers);
  } finally {
    await server.close();
  }
});

test("GET /overlay, /panel, /style.css e os 18 sprites PNG são servidos", async () => {
  const h = await startHarness();
  try {
    const overlay = await fetch(`${h.base}/overlay`);
    assert.equal(overlay.status, 200);
    assert.match(overlay.headers.get("content-type") ?? "", /text\/html/);
    const indexFile = await readFile(new URL("../overlay/index.html", import.meta.url), "utf8");
    assert.equal(await overlay.text(), indexFile);

    const panel = await fetch(`${h.base}/panel`);
    assert.equal(panel.status, 200);
    assert.match(panel.headers.get("content-type") ?? "", /text\/html/);
    const panelFile = await readFile(new URL("../overlay/panel.html", import.meta.url), "utf8");
    assert.equal(await panel.text(), panelFile);

    const style = await fetch(`${h.base}/style.css`);
    assert.equal(style.status, 200);
    assert.match(style.headers.get("content-type") ?? "", /text\/css/);
    const styleFile = await readFile(new URL("../overlay/style.css", import.meta.url), "utf8");
    assert.equal(await style.text(), styleFile);

    const sprites = [
      "neutro-0", "neutro-1", "neutro-2",
      "feliz-0", "feliz-1", "feliz-2",
      "bravo-0", "bravo-1", "bravo-2",
      "pensando-0", "pensando-1", "pensando-2",
      "idle-0", "idle-1", "idle-2",
      "blink-1", "blink-2", "blink-3",
    ];
    for (const sprite of sprites) {
      const response = await fetch(`${h.base}/sprites/${sprite}.png`);
      assert.equal(response.status, 200, `/sprites/${sprite}.png`);
      assert.match(response.headers.get("content-type") ?? "", /image\/png/);
      const body = Buffer.from(await response.arrayBuffer());
      assert.deepEqual([...body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "sprite deve ser PNG");
    }

    const missing = await fetch(`${h.base}/sprites/neutro-3.png`);
    assert.equal(missing.status, 404);
  } finally {
    await h.close();
  }
});

test("GET /dist/*.js é servido a partir de overlayRoot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assistente-live-overlay-"));
  try {
    await mkdir(join(dir, "dist"));
    await writeFile(join(dir, "dist", "overlay.js"), "export const ok = true;\n", "utf8");
    const h = await startHarness({ overlayRoot: dir });
    try {
      const response = await fetch(`${h.base}/dist/overlay.js`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /javascript/);
      assert.equal(await response.text(), "export const ok = true;\n");
    } finally {
      await h.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /api/mute valida booleano e reflete em GET /api/state", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const mute = await fetch(`${base}/api/mute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ muted: true }),
    });
    assert.equal(mute.status, 200);
    assertNoCors(mute.headers);
    assert.deepEqual(await mute.json(), { muted: true });

    const state = await fetch(`${base}/api/state`);
    assert.deepEqual(await state.json(), {
      muted: true,
      afk: false,
      log: [],
      configured: true,
      streamerbot: "disabled",
      streamerbotInfo: { status: "disabled", host: "", port: 0 },
      overlayClients: 0,
      obs: "disabled",
      live: { behavior: "normal", replyInChat: true, callByName: true, topic: "", game: "" },
    });

    const unmute = await fetch(`${base}/api/mute`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ muted: false }),
    });
    assert.equal(unmute.status, 200);
    assert.deepEqual(await unmute.json(), { muted: false });

    for (const body of [{ muted: "true" }, { muted: 1 }, {}, { muted: null }]) {
      const bad = await fetch(`${base}/api/mute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, `corpo inválido: ${JSON.stringify(body)}`);
      assertNoCors(bad.headers);
    }
  } finally {
    await server.close();
  }
});

test("POST /api/test devolve 202 {} e entrega a mensagem como plataforma teste", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const response = await fetch(`${base}/api/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: "Bia", text: "!mascote oi" }),
    });
    assert.equal(response.status, 202);
    assertNoCors(response.headers);
    assert.deepEqual(await response.json(), {});
    assert.equal(fake.handled.length, 1);
    const msg = fake.handled[0];
    assert.equal(msg.platform, "teste");
    assert.equal(msg.user, "Bia");
    assert.equal(msg.text, "!mascote oi");
  } finally {
    await server.close();
  }
});

test("POST /api/test rejeita JSON inválido e campos ausentes ou de tipo errado com 400", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const malformed = await fetch(`${base}/api/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{ isto não é json",
    });
    assert.equal(malformed.status, 400);

    const nonObject = await fetch(`${base}/api/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "[]",
    });
    assert.equal(nonObject.status, 400);

    const bodies: unknown[] = [
      {},
      { user: "Ana" },
      { text: "!mascote oi" },
      { user: 7, text: "!mascote oi" },
      { user: "Ana", text: 7 },
    ];
    for (const body of bodies) {
      const response = await fetch(`${base}/api/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, `corpo: ${JSON.stringify(body)}`);
      assertNoCors(response.headers);
    }
    assert.equal(fake.handled.length, 0);
  } finally {
    await server.close();
  }
});

test("POST sem Content-Type application/json devolve 415", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    for (const endpoint of ["/api/mute", "/api/test"]) {
      const body = endpoint === "/api/mute" ? '{"muted":true}' : '{"user":"Ana","text":"!mascote oi"}';
      for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
        const response = await fetch(`${base}${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": contentType },
          body,
        });
        assert.equal(response.status, 415, `${endpoint} com ${contentType}`);
        assertNoCors(response.headers);
      }
    }
    const noType = await rawExchange(
      server.port,
      rawRequest("POST", "/api/mute", { Host: `127.0.0.1:${server.port}` }, '{"muted":true}'),
    );
    assert.equal(noType.status, 415);
    assert.equal(fake.handled.length, 0);
  } finally {
    await server.close();
  }
});

test("corpo acima de 16 KB devolve 413", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const big = JSON.stringify({ muted: true, pad: "a".repeat(17 * 1024) });
    const response = await fetch(`${base}/api/mute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: big,
    });
    assert.equal(response.status, 413);
    assertNoCors(response.headers);
  } finally {
    await server.close();
  }
});

test("Host diferente de 127.0.0.1:<porta> ou localhost:<porta> devolve 403", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  try {
    const forbidden = await rawExchange(
      server.port,
      rawRequest("GET", "/api/state", { Host: "evil.com" }),
    );
    assert.equal(forbidden.status, 403);
    const allowed = await rawExchange(
      server.port,
      rawRequest("GET", "/api/state", { Host: `localhost:${server.port}` }),
    );
    assert.equal(allowed.status, 200);
  } finally {
    await server.close();
  }
});

test("rota desconhecida devolve 404", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    assert.equal((await fetch(`${base}/nao-existe`)).status, 404);
    assert.equal((await fetch(`${base}/api/desconhecida`)).status, 404);
    const post = await fetch(`${base}/api/desconhecida`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(post.status, 404);
    assertNoCors(post.headers);
  } finally {
    await server.close();
  }
});

test("WebSocket /ws entrega os três tipos de mensagem no formato do contrato", async () => {
  const h = await startHarness();
  const client = await openWs(h.port);
  try {
    h.server.broadcast({ type: "thinking" });
    h.server.broadcast({ type: "say", text: "Olá!", expression: "feliz" });
    h.server.broadcast({ type: "idle" });
    await waitFor(() => client.messages.length === 3);

    assert.deepEqual(client.messages[0], { type: "thinking" });
    assert.deepEqual(Object.keys(client.messages[0]).sort(), ["type"]);
    assert.deepEqual(client.messages[1], { type: "say", text: "Olá!", expression: "feliz" });
    assert.deepEqual(Object.keys(client.messages[1]).sort(), ["expression", "text", "type"]);
    assert.ok(
      ["neutro", "feliz", "bravo", "pensando"].includes(String(client.messages[1].expression)),
    );
    assert.deepEqual(client.messages[2], { type: "idle" });
    assert.deepEqual(Object.keys(client.messages[2]).sort(), ["type"]);
  } finally {
    client.ws.close();
    await h.close();
  }
});

test("caminho feliz: chamada da Twitch gera thinking, say e exatamente um reply", async () => {
  const h = await startHarness();
  const client = await openWs(h.port);
  try {
    h.pipeline.handle({
      platform: "twitch",
      userId: "42",
      user: "Ana",
      text: "!mascote qual é a boa de hoje?",
      isMod: false,
      isBroadcaster: false,
    });

    await waitFor(() => h.replies.length === 1 && client.messages.length >= 2);
    assert.equal(client.messages[0].type, "thinking");
    assert.deepEqual(client.messages[1], {
      type: "say",
      text: "Resposta do mascote",
      expression: "feliz",
    });
    assert.equal(h.replies.length, 1);
    assert.equal(h.replies[0].platform, "twitch");
    assert.equal(h.replies[0].user, "Ana");
    assert.ok(h.replies[0].text.includes("Resposta do mascote"));
  } finally {
    client.ws.close();
    await h.close();
  }
});

test("log em anel mantém as últimas 50 entradas, mais nova por último", async () => {
  const config = configWith({
    userCooldownSec: 0,
    globalCooldownSec: 0,
    maxQueue: 200,
  });
  const h = await startHarness({ config });
  try {
    const total = 55;
    for (let i = 1; i <= total; i++) {
      h.pipeline.handle({
        platform: "twitch",
        userId: `id-${i}`,
        user: `u${i}`,
        text: `!mascote pergunta ${i}`,
        isMod: false,
        isBroadcaster: false,
      });
    }
    await waitFor(() => h.pipeline.state().log.some((entry) => entry.user === `u${total}` && entry.kind === "out"));
    const log = h.pipeline.state().log;
    assert.equal(log.length, 50);
    assert.equal(log[log.length - 1].user, `u${total}`);
    assert.equal(log[log.length - 1].kind, "out");
    for (const entry of log) {
      assert.deepEqual(Object.keys(entry).sort(), ["kind", "platform", "text", "time", "user"]);
      assert.ok(["in", "out", "drop", "error"].includes(entry.kind));
      assert.equal(new Date(entry.time).toISOString(), entry.time);
      assert.equal(typeof entry.platform, "string");
      assert.equal(typeof entry.user, "string");
      assert.equal(typeof entry.text, "string");
    }
  } finally {
    await h.close();
  }
});

test("nenhuma resposta HTTP envia cabeçalhos CORS", async () => {
  const fake = makeFakePipeline();
  const server = await startServer({ port: 0, pipeline: fake.pipeline });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    assertNoCors((await fetch(`${base}/api/state`)).headers);
    assertNoCors((await fetch(`${base}/overlay`)).headers);
    assertNoCors((await fetch(`${base}/nao-existe`)).headers);
    const responses = [
      await rawExchange(server.port, rawRequest("GET", "/api/state", { Host: "evil.com" })),
      await rawExchange(
        server.port,
        rawRequest("POST", "/api/mute", { Host: `127.0.0.1:${server.port}`, "Content-Type": "text/plain" }, "{}"),
      ),
      await rawExchange(
        server.port,
        rawRequest("POST", "/api/mute", { Host: `127.0.0.1:${server.port}`, "Content-Type": "application/json" }, "{"),
      ),
    ];
    for (const response of responses) {
      const headerNames = response.head
        .split("\r\n")
        .slice(1)
        .map((line) => line.split(":")[0].trim().toLowerCase());
      assert.equal(headerNames.some((name) => name.startsWith("access-control-")), false);
    }
  } finally {
    await server.close();
  }
});

