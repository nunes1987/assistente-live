import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import WebSocket from "ws";
import { DEFAULT_CONFIG, loadConfig, saveConfig } from "./config.ts";
import type { Appearance, Config } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import { validatePersona } from "./persona.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, ServerVoice, StartedServer } from "./server.ts";

interface FakeAdmin {
  admin: ServerAdmin;
  state: {
    savedInput: unknown;
    savedClear: boolean | null;
    savedObsClear: boolean | null;
    savedSearchClear: boolean | null;
    savedCalls: number;
    onSavedCalls: number;
    ttsCalls: Array<string | undefined>;
    persona: string;
  };
  config: Config;
}

const TTS_AUDIO_PATH = "/audio/11111111-2222-4333-8444-555555555555.mp3";

function makeAdmin(overrides: Partial<ServerAdmin> = {}): FakeAdmin {
  const config = structuredClone(DEFAULT_CONFIG);
  config.llm.apiKey = "file-secret-key";
  const state = {
    savedInput: null as unknown,
    savedClear: null as boolean | null,
    savedObsClear: null as boolean | null,
    savedSearchClear: null as boolean | null,
    savedCalls: 0,
    onSavedCalls: 0,
    ttsCalls: [] as Array<string | undefined>,
    persona: "Você é o Mascote.",
  };
  const admin: ServerAdmin = {
    configured: () => true,
    streamerbotStatus: () => "connected",
    getConfig: () => ({
      config: structuredClone(config),
      hasApiKey: config.llm.apiKey !== "",
      apiKeyFromEnv: false,
      searchKeyFromEnv: false,
      configured: true,
    }),
    saveConfig: (input, clearApiKey, clearObsPassword, clearSearchKey = false) => {
      const port = (input as { server?: { port?: unknown } } | null)?.server?.port;
      if (port === 70000) throw new Error("Configuração inválida: server.port deve ser um inteiro entre 1 e 65535");
      state.savedInput = input;
      state.savedClear = clearApiKey;
      state.savedObsClear = clearObsPassword;
      state.savedSearchClear = clearSearchKey;
      state.savedCalls++;
      return { panelUrl: `http://127.0.0.1:${typeof port === "number" ? port : 3737}/panel` };
    },
    testLlm: async () => ({ ok: true, text: "Oi!", expression: "feliz" }),
    testTts: async (preset) => {
      state.ttsCalls.push(preset);
      return { ok: true, audio: TTS_AUDIO_PATH };
    },
    onSaved: () => {
      state.onSavedCalls++;
    },
    getPersona: () => state.persona,
    savePersona: (text) => {
      state.persona = validatePersona(text);
    },
    viewers: {
      list: () => [],
      forget: () => false,
      clear: () => {},
    },
    ...overrides,
  };
  return { admin, state, config };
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

function makeOverlayRoot(): string {
  const base = mkdtempSync(join(tmpdir(), "assistente-live-srv-"));
  const root = join(base, "overlay");
  mkdirSync(join(root, "dist"), { recursive: true });
  mkdirSync(join(root, "sprites"), { recursive: true });
  mkdirSync(join(root, "fonts"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><html><body>overlay</body></html>");
  writeFileSync(join(root, "panel.html"), "<!doctype html><html><body>painel</body></html>");
  writeFileSync(join(root, "style.css"), "body{margin:0}");
  writeFileSync(join(root, "dist", "overlay.js"), "console.log('ok');");
  writeFileSync(join(root, "sprites", "neutro-0.svg"), "<svg></svg>");
  writeFileSync(join(root, "sprites", "idle-0.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(root, "fonts", "test.ttf"), Buffer.from([0x00, 0x01, 0x00, 0x00]));
  writeFileSync(join(root, "fonts", "OFL.txt"), "licenca");
  writeFileSync(join(root, "config.json"), "{}");
  writeFileSync(join(base, "package.json"), '{"secret":true}');
  writeFileSync(join(base, "notes.txt"), "fora");
  return root;
}

async function setup(
  admin?: ServerAdmin,
  audio?: { get(id: string): Buffer | undefined },
  appearance?: () => Appearance,
  voice?: ServerVoice,
): Promise<{ server: StartedServer; port: number; cleanup: () => Promise<void> }> {
  const overlayRoot = makeOverlayRoot();
  const config = structuredClone(DEFAULT_CONFIG);
  config.moderation.userCooldownSec = 0;
  config.moderation.globalCooldownSec = 0;
  let server: StartedServer | null = null;
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => ({ text: "Oi teste", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: (msg) => server?.broadcast(msg) },
    reply: async () => {},
    getPersona: () => "Você é o Mascote, o assistente simpático e brincalhão da live.",
    now: () => 0,
    setTimer: () => 0,
  });
  server = await startServer({ port: 0, pipeline, overlayRoot, admin, audio, appearance, voice });
  const port = server.port;
  return {
    server,
    port,
    cleanup: async () => {
      await server?.close();
      rmSync(dirname(overlayRoot), { recursive: true, force: true });
    },
  };
}

function settle(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openSocket(
  url: string,
  headers?: Record<string, string>,
): Promise<{ ws: WebSocket; received: any[] }> {
  const ws = new WebSocket(url, headers ? { headers } : undefined);
  const received: any[] = [];
  ws.on("message", (data) => received.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, received };
}

test("GET /overlay, /panel and static files are served", async () => {
  const { port, cleanup } = await setup();
  try {
    const overlay = await httpRequest(port, "/overlay");
    assert.equal(overlay.status, 200);
    assert.ok(overlay.headers["content-type"]?.includes("text/html"));
    assert.ok(overlay.body.includes("overlay"));

    const panel = await httpRequest(port, "/panel");
    assert.equal(panel.status, 200);
    assert.ok(panel.body.includes("painel"));

    const css = await httpRequest(port, "/style.css");
    assert.equal(css.status, 200);
    assert.ok(css.headers["content-type"]?.includes("text/css"));

    const js = await httpRequest(port, "/dist/overlay.js");
    assert.equal(js.status, 200);
    assert.ok(js.headers["content-type"]?.includes("javascript"));

    const svg = await httpRequest(port, "/sprites/neutro-0.svg");
    assert.equal(svg.status, 200);
    assert.ok(svg.headers["content-type"]?.includes("image/svg+xml"));
  } finally {
    await cleanup();
  }
});

test("static files .ttf, .txt and .png are served with the right content type", async () => {
  const { port, cleanup } = await setup();
  try {
    const ttf = await httpRequest(port, "/fonts/test.ttf");
    assert.equal(ttf.status, 200);
    assert.equal(ttf.headers["content-type"], "font/ttf");

    const txt = await httpRequest(port, "/fonts/OFL.txt");
    assert.equal(txt.status, 200);
    assert.equal(txt.headers["content-type"], "text/plain; charset=utf-8");
    assert.equal(txt.body, "licenca");

    const png = await httpRequest(port, "/sprites/idle-0.png");
    assert.equal(png.status, 200);
    assert.equal(png.headers["content-type"], "image/png");
  } finally {
    await cleanup();
  }
});

test("WS sends the appearance message first when the option is provided", async () => {
  const appearance = { ...DEFAULT_CONFIG.appearance, bubbleStyle: "nuvem" as const, mascotScale: 5 };
  const { port, cleanup } = await setup(undefined, undefined, () => appearance);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  try {
    const first = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout waiting for appearance")), 2000);
      ws.on("message", (data) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(data)));
      });
      ws.once("error", reject);
    });
    assert.deepEqual(first, { type: "appearance", appearance });
  } finally {
    ws.close();
    await cleanup();
  }
});

test("WS sends no appearance message when the option is omitted", async () => {
  const { server, port, cleanup } = await setup();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const received = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout waiting for message")), 2000);
      ws.on("message", (data) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(data)));
      });
    });
    server.broadcast({ type: "idle" });
    assert.deepEqual(await received, { type: "idle" });
  } finally {
    ws.close();
    await cleanup();
  }
});

test("path traversal is refused with 404", async () => {
  const { port, cleanup } = await setup();
  try {
    for (const path of ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json", "/%2e%2e%2fnotes.txt"]) {
      const res = await httpRequest(port, path);
      assert.equal(res.status, 404, `path ${path}`);
    }
    const txt = await httpRequest(port, "/notes.txt");
    assert.equal(txt.status, 404);
  } finally {
    await cleanup();
  }
});

test("wrong Host gets 403 and no CORS headers are sent", async () => {
  const { port, cleanup } = await setup();
  try {
    const forbidden = await httpRequest(port, "/api/state", { headers: { Host: "evil.example" } });
    assert.equal(forbidden.status, 403);
    const forbiddenPort = await httpRequest(port, "/overlay", { headers: { Host: `127.0.0.1:${port + 1}` } });
    assert.equal(forbiddenPort.status, 403);

    const ok = await httpRequest(port, "/api/state");
    assert.equal(ok.status, 200);
    for (const name of Object.keys(ok.headers)) {
      assert.ok(!name.toLowerCase().startsWith("access-control-"), `unexpected header ${name}`);
    }
    const localhost = await httpRequest(port, "/api/state", { headers: { Host: `localhost:${port}` } });
    assert.equal(localhost.status, 200);
  } finally {
    await cleanup();
  }
});

test("POST without JSON content type gets 415", async () => {
  const { port, cleanup } = await setup();
  try {
    const noType = await httpRequest(port, "/api/mute", { method: "POST", body: '{"muted":true}' });
    assert.equal(noType.status, 415);
    const textType = await httpRequest(port, "/api/mute", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: '{"muted":true}',
    });
    assert.equal(textType.status, 415);
  } finally {
    await cleanup();
  }
});

test("bad JSON and wrong field types get 400", async () => {
  const { port, cleanup } = await setup();
  try {
    const badJson = await httpRequest(port, "/api/mute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{oops",
    });
    assert.equal(badJson.status, 400);

    const wrongType = await httpRequest(port, "/api/mute", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ muted: "sim" }),
    });
    assert.equal(wrongType.status, 400);

    const badTest = await httpRequest(port, "/api/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user: 1, text: "oi" }),
    });
    assert.equal(badTest.status, 400);
  } finally {
    await cleanup();
  }
});

test("body over 16 KB gets 413", async () => {
  const { port, cleanup } = await setup();
  try {
    const big = JSON.stringify({ muted: true, pad: "x".repeat(17 * 1024) });
    const res = await httpRequest(port, "/api/mute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: big,
    });
    assert.equal(res.status, 413);
  } finally {
    await cleanup();
  }
});

test("/api/mute then /api/state reflects it", async () => {
  const { port, cleanup } = await setup();
  try {
    const before = await httpRequest(port, "/api/state");
    assert.deepEqual(JSON.parse(before.body), {
      muted: false,
      afk: false,
      log: [],
      configured: true,
      streamerbot: "disabled",
      streamerbotInfo: { status: "disabled", host: "", port: 0 },
      overlayClients: 0,
      obs: "disabled",
      live: { behavior: "normal", replyInChat: true, callByName: true, topic: "", game: "" },
    });

    const mute = await httpRequest(port, "/api/mute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ muted: true }),
    });
    assert.equal(mute.status, 200);
    assert.deepEqual(JSON.parse(mute.body), { muted: true });

    const after = await httpRequest(port, "/api/state");
    assert.equal(JSON.parse(after.body).muted, true);
  } finally {
    await cleanup();
  }
});

test("/api/afk validates boolean, reflects in /api/state and rejects non-JSON", async () => {
  const { port, cleanup } = await setup();
  try {
    const before = JSON.parse((await httpRequest(port, "/api/state")).body);
    assert.equal(before.afk, false);

    const on = await httpRequest(port, "/api/afk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ afk: true }),
    });
    assert.equal(on.status, 200);
    assert.deepEqual(JSON.parse(on.body), { afk: true });
    assert.equal(JSON.parse((await httpRequest(port, "/api/state")).body).afk, true);

    const off = await httpRequest(port, "/api/afk", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ afk: false }),
    });
    assert.equal(off.status, 200);
    assert.deepEqual(JSON.parse(off.body), { afk: false });
    assert.equal(JSON.parse((await httpRequest(port, "/api/state")).body).afk, false);

    for (const body of [{ afk: "sim" }, { afk: 1 }, {}, { afk: null }]) {
      const bad = await httpRequest(port, "/api/afk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, `corpo inválido: ${JSON.stringify(body)}`);
      assert.equal(bad.body, "Campo afk deve ser booleano");
    }

    const noType = await httpRequest(port, "/api/afk", { method: "POST", body: '{"afk":true}' });
    assert.equal(noType.status, 415);
  } finally {
    await cleanup();
  }
});

test("/api/test returns 202 and a say reaches a connected WS client", async () => {
  const { port, cleanup } = await setup();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const sayPromise = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout waiting for say")), 2000);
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
    assert.deepEqual(JSON.parse(res.body), {});
    const say = await sayPromise;
    assert.deepEqual(say, { type: "say", text: "Oi teste", expression: "feliz" });
  } finally {
    ws.close();
    await cleanup();
  }
});

test("WS upgrade with wrong Host is refused with 403", async () => {
  const { port, cleanup } = await setup();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Host: "evil.example" } });
  try {
    const status = await new Promise<number>((resolve, reject) => {
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.once("open", () => reject(new Error("should not open")));
      ws.once("error", () => {});
    });
    assert.equal(status, 403);
  } finally {
    ws.terminate();
    await cleanup();
  }
});

test("WS upgrade rejects cross-origin requests, accepts local origins and requests without Origin", async () => {
  const { server, port, cleanup } = await setup();
  let panel: Awaited<ReturnType<typeof openSocket>> | null = null;
  let local: Awaited<ReturnType<typeof openSocket>> | null = null;
  let localhost: Awaited<ReturnType<typeof openSocket>> | null = null;
  try {
    for (const path of ["/ws", "/ws?client=panel"]) {
      const evil = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
        headers: { Origin: "https://evil.example" },
      });
      try {
        const status = await new Promise<number>((resolve, reject) => {
          evil.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
          evil.once("open", () => reject(new Error("should not open")));
          evil.once("error", () => {});
        });
        assert.equal(status, 403, `path ${path}`);
      } finally {
        evil.terminate();
      }
    }

    panel = await openSocket(`ws://127.0.0.1:${port}/ws?client=panel`);
    assert.equal(server.listen(), true);
    await settle(40);
    assert.deepEqual(panel.received, [{ type: "listen" }]);

    local = await openSocket(`ws://127.0.0.1:${port}/ws`, { Origin: `http://127.0.0.1:${port}` });
    localhost = await openSocket(`ws://127.0.0.1:${port}/ws`, { Origin: `http://localhost:${port}` });
    server.broadcast({ type: "idle" });
    await settle(40);
    assert.deepEqual(local.received, [{ type: "idle" }]);
    assert.deepEqual(localhost.received, [{ type: "idle" }]);
  } finally {
    panel?.ws.close();
    local?.ws.close();
    localhost?.ws.close();
    await cleanup();
  }
});

test("rotas /api/* recusam Origin de fora e aceitam sem Origin, 127.0.0.1 e localhost", async () => {
  const fake = makeAdmin({
    testReply: async (platform) => ({ ok: true, action: `Mascote: Responder ${platform}` }),
  });
  const { port, cleanup } = await setup(fake.admin, undefined, undefined, {
    enabled: () => true,
    start: () => Promise.resolve(),
  });
  try {
    const rotas: Array<{ path: string; method: string; body: string; ok: number }> = [
      { path: "/api/config", method: "GET", body: "", ok: 200 },
      { path: "/api/test", method: "POST", body: JSON.stringify({ user: "Tester", text: "oi" }), ok: 202 },
      {
        path: "/api/streamerbot/test-reply",
        method: "POST",
        body: JSON.stringify({ platform: "twitch", confirm: true }),
        ok: 200,
      },
      { path: "/api/voice", method: "POST", body: JSON.stringify({ text: "oi" }), ok: 202 },
    ];
    for (const rota of rotas) {
      const headers: Record<string, string> = rota.method === "POST" ? { "Content-Type": "application/json" } : {};
      const base = {
        method: rota.method,
        headers,
        body: rota.method === "POST" ? rota.body : undefined,
      };
      const semOrigin = await httpRequest(port, rota.path, base);
      assert.equal(semOrigin.status, rota.ok, `${rota.path} sem Origin`);
      for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
        const local = await httpRequest(port, rota.path, { ...base, headers: { ...base.headers, Origin: origin } });
        assert.equal(local.status, rota.ok, `${rota.path} com Origin ${origin}`);
      }
      for (const origin of ["https://evil.example", `http://127.0.0.1:${port + 1}`, "null"]) {
        const evil = await httpRequest(port, rota.path, { ...base, headers: { ...base.headers, Origin: origin } });
        assert.equal(evil.status, 403, `${rota.path} com Origin ${origin}`);
        assert.equal(evil.body, "Origem não permitida");
      }
    }
  } finally {
    await cleanup();
  }
});

test("without admin, new routes return 404 and /api/state gets configured and streamerbot", async () => {
  const { port, cleanup } = await setup();
  try {
    const state = await httpRequest(port, "/api/state");
    const stateBody = JSON.parse(state.body);
    assert.equal(stateBody.configured, true);
    assert.equal(stateBody.streamerbot, "disabled");

    assert.equal((await httpRequest(port, "/api/config")).status, 404);
    const post = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {} }),
    });
    assert.equal(post.status, 404);
    const llmTest = await httpRequest(port, "/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(llmTest.status, 404);
    const ttsTest = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(ttsTest.status, 404);
    assert.equal((await httpRequest(port, "/api/persona")).status, 404);
    const personaPost = await httpRequest(port, "/api/persona", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "oi" }),
    });
    assert.equal(personaPost.status, 404);

    assert.equal((await httpRequest(port, "/api/viewers")).status, 404);
    for (const path of ["/api/viewers/forget", "/api/viewers/clear"]) {
      const res = await httpRequest(port, path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "twitch:u1" }),
      });
      assert.equal(res.status, 404, path);
    }
  } finally {
    await cleanup();
  }
});

test("with admin, /api/state reflects configured and streamerbot status", async () => {
  const fake = makeAdmin({ configured: () => false, streamerbotStatus: () => "connecting" });
  const { port, cleanup } = await setup(fake.admin);
  try {
    const state = await httpRequest(port, "/api/state");
    const body = JSON.parse(state.body);
    assert.equal(body.configured, false);
    assert.equal(body.streamerbot, "connecting");
    assert.equal(body.muted, false);
    assert.deepEqual(body.log, []);
  } finally {
    await cleanup();
  }
});

test("GET /api/config never contains the API key and reports key flags", async () => {
  const fake = makeAdmin({
    getConfig: () => ({
      config: (() => {
        const c = structuredClone(DEFAULT_CONFIG);
        c.llm.apiKey = "file-secret-key";
        c.server.port = 4111;
        return c;
      })(),
      hasApiKey: true,
      apiKeyFromEnv: true,
      searchKeyFromEnv: true,
      configured: true,
    }),
  });
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config");
    assert.equal(res.status, 200);
    assert.ok(res.headers["content-type"]?.includes("application/json"));
    assert.ok(!res.body.includes("file-secret-key"), "corpo não pode conter a chave");
    const body = JSON.parse(res.body);
    assert.equal(body.config.llm.apiKey, "");
    assert.equal(body.config.server.port, 4111);
    assert.deepEqual(body.config.search, { enabled: true, cooldownSeconds: 30, apiKey: "" });
    assert.equal(body.hasApiKey, true);
    assert.equal(body.apiKeyFromEnv, true);
    assert.equal(body.searchKeyFromEnv, true);
    assert.equal(body.searchKeyStored, false);
    assert.equal(body.configured, true);
  } finally {
    await cleanup();
  }
});

test("POST /api/config invalid config returns 400 with error and does not save", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { server: { port: 70000 } } }),
    });
    assert.equal(res.status, 400);
    assert.ok(res.headers["content-type"]?.includes("application/json"));
    const body = JSON.parse(res.body);
    assert.ok(typeof body.error === "string" && body.error.includes("server.port"));
    assert.equal(fake.state.savedCalls, 0);
    assert.equal(fake.state.onSavedCalls, 0);
  } finally {
    await cleanup();
  }
});

test("POST /api/config valid returns panelUrl and calls onSaved once after response", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const body = { config: { server: { port: 4222 } } };
    const res = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      restarting: true,
      panelUrl: "http://127.0.0.1:4222/panel",
    });
    assert.equal(fake.state.savedCalls, 1);
    assert.equal(fake.state.savedClear, false);
    await settle(60);
    assert.equal(fake.state.onSavedCalls, 1);
  } finally {
    await cleanup();
  }
});

test("POST /api/config passes clearApiKey through and rejects non-boolean", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, clearApiKey: true }),
    });
    assert.equal(res.status, 200);
    assert.equal(fake.state.savedClear, true);

    const bad = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, clearApiKey: "sim" }),
    });
    assert.equal(bad.status, 400);
    assert.equal(fake.state.savedCalls, 1);
  } finally {
    await cleanup();
  }
});

test("/api/state includes obs status and defaults to disabled", async () => {
  const { port, cleanup } = await setup();
  try {
    const res = await httpRequest(port, "/api/state");
    assert.equal(JSON.parse(res.body).obs, "disabled");
  } finally {
    await cleanup();
  }
  const fake = makeAdmin({ obsStatus: () => "ok" });
  const second = await setup(fake.admin);
  try {
    const res = await httpRequest(second.port, "/api/state");
    assert.equal(JSON.parse(res.body).obs, "ok");
  } finally {
    await second.cleanup();
  }
});

test("GET /api/obs/resources returns scenes/sources, handles errors, and enforces 403/404", async () => {
  // Without admin
  const bare = await setup();
  try {
    const res = await httpRequest(bare.port, "/api/obs/resources");
    assert.equal(res.status, 404);
  } finally {
    await bare.cleanup();
  }

  // With admin but without obsResources
  const withoutFn = await setup(makeAdmin().admin);
  try {
    const res = await httpRequest(withoutFn.port, "/api/obs/resources");
    assert.equal(res.status, 404);
  } finally {
    await withoutFn.cleanup();
  }

  // Connected
  const connected = makeAdmin({
    obsResources: async () => ({
      connected: true,
      status: "ok",
      scenes: ["Conversa", "Jogo"],
      sources: ["Microfone"],
      message: "Encontrei 2 cenas e 1 fonte no OBS.",
    }),
  });
  const s1 = await setup(connected.admin);
  try {
    const ok = await httpRequest(s1.port, "/api/obs/resources");
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), {
      connected: true,
      status: "ok",
      scenes: ["Conversa", "Jogo"],
      sources: ["Microfone"],
      message: "Encontrei 2 cenas e 1 fonte no OBS.",
    });

    const badHost = await httpRequest(s1.port, "/api/obs/resources", { headers: { Host: "evil.example" } });
    assert.equal(badHost.status, 403);
    const badOrigin = await httpRequest(s1.port, "/api/obs/resources", {
      headers: { Origin: "http://evil.example" },
    });
    assert.equal(badOrigin.status, 403);
  } finally {
    await s1.cleanup();
  }

  // Unexpected throw
  const failing = makeAdmin({
    obsResources: async () => {
      throw new Error("segredo-obs-password");
    },
  });
  const s2 = await setup(failing.admin);
  try {
    const res = await httpRequest(s2.port, "/api/obs/resources");
    assert.equal(res.status, 200);
    assert.equal(res.body.includes("segredo-obs-password"), false);
    assert.deepEqual(JSON.parse(res.body), {
      connected: false,
      status: "offline",
      scenes: [],
      sources: [],
      message: "Não consegui buscar cenas e fontes do OBS agora. Confira se o OBS está aberto e tente de novo.",
    });
  } finally {
    await s2.cleanup();
  }
});

test("GET /api/config blanks obs.password and reports hasObsPassword", async () => {
  const fake = makeAdmin({
    getConfig: () => {
      const c = structuredClone(DEFAULT_CONFIG);
      c.obs = { enabled: true, host: "127.0.0.1", port: 4455, password: "obs-secret-password" };
      return {
        config: c,
        hasApiKey: false,
        hasObsPassword: true,
        apiKeyFromEnv: false,
        searchKeyFromEnv: false,
        configured: true,
      };
    },
  });
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config");
    assert.equal(res.status, 200);
    assert.ok(!res.body.includes("obs-secret-password"), "corpo não pode conter a senha do OBS");
    const body = JSON.parse(res.body);
    assert.equal(body.config.obs.password, "");
    assert.equal(body.config.obs.enabled, true);
    assert.equal(body.hasObsPassword, true);
  } finally {
    await cleanup();
  }
});

test("POST /api/config passes clearObsPassword through and rejects non-boolean", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, clearObsPassword: true }),
    });
    assert.equal(res.status, 200);
    assert.equal(fake.state.savedObsClear, true);
    assert.equal(fake.state.savedClear, false);

    const bad = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, clearObsPassword: "x" }),
    });
    assert.equal(bad.status, 400);
    assert.ok(JSON.parse(bad.body).error.includes("clearObsPassword"));
    assert.equal(fake.state.savedCalls, 1);
  } finally {
    await cleanup();
  }
});

test("POST /api/config keeps and clears the stored OBS password with a real config file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-obs-cfg-"));
  const cfgPath = join(dir, "config.json");
  try {
    writeFileSync(
      cfgPath,
      JSON.stringify({ server: { port: 3737 }, obs: { enabled: true, password: "segredo-obs" } }),
      "utf8",
    );
    const fake = makeAdmin({
      getConfig: () => {
        const cfg = loadConfig(cfgPath);
        const raw = JSON.parse(readFileSync(cfgPath, "utf8")) as { obs?: { password?: unknown } };
        const hasObsPassword = typeof raw.obs?.password === "string" && raw.obs.password !== "";
        const copy = structuredClone(cfg);
        copy.obs.password = "";
        return {
          config: copy,
          hasApiKey: false,
          hasObsPassword,
          apiKeyFromEnv: false,
          searchKeyFromEnv: false,
          configured: true,
        };
      },
      saveConfig: (input, clearApiKey, clearObsPassword, clearSearchKey = false) => {
        const saved = saveConfig(cfgPath, input, clearApiKey, clearObsPassword, clearSearchKey);
        return { panelUrl: `http://127.0.0.1:${saved.server.port}/panel` };
      },
    });
    const { port, cleanup } = await setup(fake.admin);
    try {
      const beforeRes = await httpRequest(port, "/api/config");
      assert.ok(!beforeRes.body.includes("segredo-obs"));
      const before = JSON.parse(beforeRes.body);
      assert.equal(before.config.obs.password, "");
      assert.equal(before.hasObsPassword, true);

      const keep = await httpRequest(port, "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: before.config }),
      });
      assert.equal(keep.status, 200);
      assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).obs.password, "segredo-obs");

      const clear = await httpRequest(port, "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: before.config, clearObsPassword: true }),
      });
      assert.equal(clear.status, 200);
      assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).obs.password, "");
      const after = JSON.parse((await httpRequest(port, "/api/config")).body);
      assert.equal(after.hasObsPassword, false);
    } finally {
      await cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GET /api/config blanks search.apiKey and reports searchKeyStored without leaking a hostile key", async () => {
  const hostile = "tvly-FAKE-HOSTILE-SECRET-123456";
  const fake = makeAdmin({
    getConfig: () => {
      const c = structuredClone(DEFAULT_CONFIG);
      c.search.apiKey = hostile;
      return {
        config: c,
        hasApiKey: false,
        apiKeyFromEnv: false,
        searchKeyFromEnv: false,
        searchKeyStored: true,
        configured: true,
      };
    },
  });
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config");
    assert.equal(res.status, 200);
    assert.equal(res.body.includes(hostile), false, "corpo não pode conter a chave da Tavily");
    const body = JSON.parse(res.body);
    assert.equal(body.config.search.apiKey, "");
    assert.equal(body.searchKeyStored, true);
    assert.equal(body.searchKeyFromEnv, false);
  } finally {
    await cleanup();
  }
});

test("POST /api/config passes clearSearchKey through and rejects non-boolean", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, clearSearchKey: true }),
    });
    assert.equal(res.status, 200);
    assert.equal(fake.state.savedSearchClear, true);
    assert.equal(fake.state.savedClear, false);
    assert.equal(fake.state.savedObsClear, false);

    const bad = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, clearSearchKey: "sim" }),
    });
    assert.equal(bad.status, 400);
    assert.ok(JSON.parse(bad.body).error.includes("clearSearchKey"));
    assert.equal(fake.state.savedCalls, 1);
  } finally {
    await cleanup();
  }
});

test("POST /api/config saves, keeps, replaces and clears search.apiKey with a real config file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-search-cfg-"));
  const cfgPath = join(dir, "config.json");
  const previous = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  try {
    writeFileSync(cfgPath, JSON.stringify({ server: { port: 3737 } }), "utf8");
    const fake = makeAdmin({
      getConfig: () => {
        const cfg = loadConfig(cfgPath);
        const raw = JSON.parse(readFileSync(cfgPath, "utf8")) as { search?: { apiKey?: unknown } };
        const searchKeyStored = typeof raw.search?.apiKey === "string" && raw.search.apiKey.trim() !== "";
        const copy = structuredClone(cfg);
        copy.search.apiKey = "";
        return {
          config: copy,
          hasApiKey: false,
          apiKeyFromEnv: false,
          searchKeyFromEnv: false,
          searchKeyStored,
          configured: true,
        };
      },
      saveConfig: (input, clearApiKey, clearObsPassword, clearSearchKey = false) => {
        const saved = saveConfig(cfgPath, input, clearApiKey, clearObsPassword, clearSearchKey);
        return { panelUrl: `http://127.0.0.1:${saved.server.port}/panel` };
      },
    });
    const { port, cleanup } = await setup(fake.admin);
    try {
      const before = JSON.parse((await httpRequest(port, "/api/config")).body);
      assert.equal(before.searchKeyStored, false);
      assert.equal(before.config.search.apiKey, "");

      const saveRes = await httpRequest(port, "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: { ...before.config, search: { ...before.config.search, apiKey: "tvly-FAKE-FILE-ONE" } } }),
      });
      assert.equal(saveRes.status, 200);
      assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).search.apiKey, "tvly-FAKE-FILE-ONE");
      const afterSave = await httpRequest(port, "/api/config");
      assert.equal(afterSave.body.includes("tvly-FAKE-FILE-ONE"), false);
      const afterSaveBody = JSON.parse(afterSave.body);
      assert.equal(afterSaveBody.searchKeyStored, true);
      assert.equal(afterSaveBody.config.search.apiKey, "");

      const keepRes = await httpRequest(port, "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: afterSaveBody.config }),
      });
      assert.equal(keepRes.status, 200);
      assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).search.apiKey, "tvly-FAKE-FILE-ONE");

      const replaceRes = await httpRequest(port, "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config: { ...afterSaveBody.config, search: { ...afterSaveBody.config.search, apiKey: "  tvly-FAKE-FILE-TWO  " } },
        }),
      });
      assert.equal(replaceRes.status, 200);
      assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).search.apiKey, "tvly-FAKE-FILE-TWO");

      const clearRes = await httpRequest(port, "/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: afterSaveBody.config, clearSearchKey: true }),
      });
      assert.equal(clearRes.status, 200);
      assert.equal(JSON.parse(readFileSync(cfgPath, "utf8")).search.apiKey, "");
      const afterClear = JSON.parse((await httpRequest(port, "/api/config")).body);
      assert.equal(afterClear.searchKeyStored, false);
    } finally {
      await cleanup();
    }
  } finally {
    if (previous === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/config enforces JSON content type, body limit and Host", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const textPlain = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ config: {} }),
    });
    assert.equal(textPlain.status, 415);

    const big = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: {}, pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(big.status, 413);

    const badHost = await httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "evil.example" },
      body: JSON.stringify({ config: {} }),
    });
    assert.equal(badHost.status, 403);
    assert.equal(fake.state.savedCalls, 0);
  } finally {
    await cleanup();
  }
});

test("POST /api/llm-test returns ok result, ok false error and rejects non-JSON", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const ok = await httpRequest(port, "/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { ok: true, text: "Oi!", expression: "feliz" });

    const textPlain = await httpRequest(port, "/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    assert.equal(textPlain.status, 415);
  } finally {
    await cleanup();
  }

  const errorFake = makeAdmin({ testLlm: async () => ({ ok: false, error: "LLM HTTP 401" }) });
  const second = await setup(errorFake.admin);
  try {
    const res = await httpRequest(second.port, "/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), {
      ok: false,
      error: "LLM HTTP 401",
      friendly: "A chave de API foi recusada. Confira a chave e o provedor nas Configurações.",
    });
  } finally {
    await second.cleanup();
  }
});

test("GET /audio/<uuid>.mp3 serves stored bytes with audio/mpeg and no-store, else 404/403", async () => {
  const id = "11111111-2222-4333-8444-555555555555";
  const audio = { get: (candidate: string) => (candidate === id ? Buffer.from("ID3fake-mp3") : undefined) };
  const { port, cleanup } = await setup(undefined, audio);
  try {
    const res = await httpRequest(port, `/audio/${id}.mp3`);
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "audio/mpeg");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.body, "ID3fake-mp3");

    const unknown = await httpRequest(port, "/audio/00000000-0000-4000-8000-000000000000.mp3");
    assert.equal(unknown.status, 404);

    const badHost = await httpRequest(port, `/audio/${id}.mp3`, { headers: { Host: "evil.example" } });
    assert.equal(badHost.status, 403);

    for (const path of [
      "/audio/../package.json",
      "/audio/..%2fpackage.json",
      "/audio/%2e%2e%2fpackage.json",
      "/audio/abc.mp3",
      `/audio/${id}.wav`,
      `/audio/${id}.mp3/../../package.json`,
    ]) {
      const bad = await httpRequest(port, path);
      assert.equal(bad.status, 404, path);
      assert.ok(!bad.body.includes("secret"), path);
    }
  } finally {
    await cleanup();
  }
});

test("POST /api/tts-test returns ok result, error result, 400 unknown preset and enforces body rules", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const ok = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(JSON.parse(ok.body), { ok: true, audio: TTS_AUDIO_PATH });
    assert.deepEqual(fake.state.ttsCalls, [undefined]);

    const withPreset = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "francisca-fofinha" }),
    });
    assert.equal(withPreset.status, 200);
    assert.deepEqual(fake.state.ttsCalls, [undefined, "francisca-fofinha"]);

    for (const body of [{ preset: "voz-x" }, { preset: 123 }, { preset: null }]) {
      const bad = await httpRequest(port, "/api/tts-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, JSON.stringify(body));
      const parsed = JSON.parse(bad.body) as { error?: string };
      assert.ok(typeof parsed.error === "string" && parsed.error.includes("preset"));
    }
    assert.equal(fake.state.ttsCalls.length, 2);

    const textPlain = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    assert.equal(textPlain.status, 415);

    const big = await httpRequest(port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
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

  const errorFake = makeAdmin({ testTts: async () => ({ ok: false, error: "Edge TTS caiu" }) });
  const second = await setup(errorFake.admin);
  try {
    const res = await httpRequest(second.port, "/api/tts-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: false, error: "Edge TTS caiu" });
  } finally {
    await second.cleanup();
  }
});

test("POST /api/tts-test while one is running gets 409 and frees the slot afterwards", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const fake = makeAdmin({
    testTts: async () => {
      calls++;
      await gate;
      return { ok: true, audio: TTS_AUDIO_PATH };
    },
  });
  const { port, cleanup } = await setup(fake.admin);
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
    assert.deepEqual(JSON.parse(second.body), { error: "teste em andamento" });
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

test("GET /api/persona returns the current text", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/persona");
    assert.equal(res.status, 200);
    assert.ok(res.headers["content-type"]?.includes("application/json"));
    assert.deepEqual(JSON.parse(res.body), { text: "Você é o Mascote." });
  } finally {
    await cleanup();
  }
});

test("POST /api/persona valid saves and the next GET returns the normalized text", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const res = await httpRequest(port, "/api/persona", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Sou o Mascote.\r\nFalo com a tripulação." }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true });
    const get = await httpRequest(port, "/api/persona");
    assert.equal(get.status, 200);
    assert.deepEqual(JSON.parse(get.body), { text: "Sou o Mascote.\nFalo com a tripulação." });
    assert.equal(fake.state.onSavedCalls, 0, "salvar personalidade não pode reiniciar o app");
  } finally {
    await cleanup();
  }
});

test("POST /api/persona invalid text returns 400 and does not save", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    for (const body of [{ text: "x".repeat(8001) }, { text: 5 }, { text: "" }, { text: "   " }, {}]) {
      const res = await httpRequest(port, "/api/persona", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, Object.keys(body).join(","));
      assert.ok(res.headers["content-type"]?.includes("application/json"));
      const parsed = JSON.parse(res.body) as { error?: unknown };
      assert.ok(typeof parsed.error === "string" && parsed.error.length > 0);
    }
    assert.equal(fake.state.persona, "Você é o Mascote.");
    assert.equal(fake.state.onSavedCalls, 0);
  } finally {
    await cleanup();
  }
});

test("POST /api/persona enforces JSON content type, body limit and Host", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin);
  try {
    const textPlain = await httpRequest(port, "/api/persona", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ text: "oi" }),
    });
    assert.equal(textPlain.status, 415);

    const big = await httpRequest(port, "/api/persona", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "oi", pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(big.status, 413);

    const badHost = await httpRequest(port, "/api/persona", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "evil.example" },
      body: JSON.stringify({ text: "oi" }),
    });
    assert.equal(badHost.status, 403);
    assert.equal((await httpRequest(port, "/api/persona", { headers: { Host: "evil.example" } })).status, 403);
    assert.equal(fake.state.persona, "Você é o Mascote.");
  } finally {
    await cleanup();
  }
});

test("listen goes only to the newest panel, falls back when it closes, and never reaches overlays", async () => {
  const { server, port, cleanup } = await setup();
  const overlay = await openSocket(`ws://127.0.0.1:${port}/ws`);
  const other = await openSocket(`ws://127.0.0.1:${port}/ws?client=outro`);
  const panel1 = await openSocket(`ws://127.0.0.1:${port}/ws?client=panel`);
  const panel2 = await openSocket(`ws://127.0.0.1:${port}/ws?client=panel`);
  try {
    await settle(40);
    assert.equal(server.listen(), true);
    await settle(40);
    assert.deepEqual(panel2.received, [{ type: "listen" }]);
    assert.deepEqual(panel1.received, []);
    assert.deepEqual(overlay.received, []);
    assert.deepEqual(other.received, []);

    panel2.ws.close();
    await settle(60);
    assert.equal(server.listen(), true);
    await settle(40);
    assert.deepEqual(panel1.received, [{ type: "listen" }]);
    assert.deepEqual(overlay.received, []);
    assert.deepEqual(other.received, []);

    panel1.ws.close();
    await settle(60);
    assert.equal(server.listen(), false);
    assert.deepEqual(overlay.received, []);
    assert.deepEqual(other.received, []);

    server.broadcast({ type: "idle" });
    await settle(40);
    assert.deepEqual(overlay.received, [{ type: "idle" }]);
    assert.deepEqual(other.received, [{ type: "idle" }]);
    assert.deepEqual(panel1.received, [{ type: "listen" }]);
    assert.deepEqual(panel2.received, [{ type: "listen" }]);
  } finally {
    overlay.ws.close();
    other.ws.close();
    panel1.ws.close();
    panel2.ws.close();
    await cleanup();
  }
});

test("POST /api/voice guards: 404 without admin or disabled, 415, 413, 400, 202 trimmed, 409 busy, 202 after", async () => {
  const noAdmin = await setup(undefined, undefined, undefined, {
    enabled: () => true,
    start: () => Promise.resolve(),
  });
  try {
    const res = await httpRequest(noAdmin.port, "/api/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "oi" }),
    });
    assert.equal(res.status, 404);
  } finally {
    await noAdmin.cleanup();
  }

  let release: () => void = () => {};
  let gate: Promise<void> | null = null;
  let mode: "ok" | "busy" | "reject" = "ok";
  const starts: string[] = [];
  const voice: ServerVoice = {
    enabled: () => true,
    start: (text) => {
      starts.push(text);
      if (mode === "busy") return null;
      if (mode === "reject") return Promise.reject(new Error("falhou"));
      if (gate) return gate.then(() => {});
      return Promise.resolve();
    },
  };
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin, undefined, undefined, voice);
  try {
    const send = (body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" }) =>
      httpRequest(port, "/api/voice", {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body),
      });

    assert.equal((await send({ text: "oi" }, { "Content-Type": "text/plain" })).status, 415);
    const big = await send({ text: "oi", pad: "x".repeat(17 * 1024) });
    assert.equal(big.status, 413);
    assert.equal((await send("{oops")).status, 400);

    for (const bad of [{}, { text: "" }, { text: "   " }, { text: "x".repeat(501) }, { text: 5 }, { text: null }]) {
      const res = await send(bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
      const parsed = JSON.parse(res.body) as { error?: unknown };
      assert.ok(typeof parsed.error === "string" && parsed.error.length > 0);
    }
    assert.equal(starts.length, 0);

    const accepted = await send({ text: `  ${"a".repeat(500)}  ` });
    assert.equal(accepted.status, 202);
    assert.deepEqual(JSON.parse(accepted.body), { ok: true });
    assert.equal(starts[0].length, 500);
    assert.equal(starts[0].startsWith(" "), false);

    const trimmed = await send({ text: "  cria um clipe  " });
    assert.equal(trimmed.status, 202);
    assert.equal(starts[1], "cria um clipe");

    mode = "busy";
    const busy = await send({ text: "denovo" });
    assert.equal(busy.status, 409);
    const busyBody = JSON.parse(busy.body) as { error?: unknown };
    assert.ok(typeof busyBody.error === "string" && busyBody.error.length > 0);

    mode = "ok";
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = await send({ text: "primeiro" });
    assert.equal(first.status, 202);
    release();
    gate = null;
    const after = await send({ text: "segundo" });
    assert.equal(after.status, 202);

    mode = "reject";
    const rejected = await send({ text: "erro" });
    assert.equal(rejected.status, 202);
    await settle(40);
    const stillAlive = await httpRequest(port, "/api/state");
    assert.equal(stillAlive.status, 200);
  } finally {
    release();
    await cleanup();
  }

  const disabledFake = makeAdmin();
  const disabled = await setup(disabledFake.admin, undefined, undefined, {
    enabled: () => false,
    start: () => Promise.resolve(),
  });
  try {
    const res = await httpRequest(disabled.port, "/api/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "oi" }),
    });
    assert.equal(res.status, 404);
    const listening = await httpRequest(disabled.port, "/api/voice/listening", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on: true }),
    });
    assert.equal(listening.status, 404);
  } finally {
    await disabled.cleanup();
  }
});

test("POST /api/voice/listening validates on and broadcasts only to overlays", async () => {
  const fake = makeAdmin();
  const { port, cleanup } = await setup(fake.admin, undefined, undefined, {
    enabled: () => true,
    start: () => Promise.resolve(),
  });
  const overlay = await openSocket(`ws://127.0.0.1:${port}/ws`);
  const panel = await openSocket(`ws://127.0.0.1:${port}/ws?client=panel`);
  try {
    await settle(40);
    const on = await httpRequest(port, "/api/voice/listening", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on: true }),
    });
    assert.equal(on.status, 200);
    assert.deepEqual(JSON.parse(on.body), { ok: true });
    await settle(40);
    assert.deepEqual(overlay.received, [{ type: "listening", on: true }]);
    assert.deepEqual(panel.received, []);

    const off = await httpRequest(port, "/api/voice/listening", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on: false }),
    });
    assert.equal(off.status, 200);
    await settle(40);
    assert.deepEqual(overlay.received, [
      { type: "listening", on: true },
      { type: "listening", on: false },
    ]);

    for (const body of [{}, { on: "sim" }, { on: 1 }, { on: null }]) {
      const bad = await httpRequest(port, "/api/voice/listening", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }
    const textPlain = await httpRequest(port, "/api/voice/listening", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ on: true }),
    });
    assert.equal(textPlain.status, 415);
    const badHost = await httpRequest(port, "/api/voice/listening", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "evil.example" },
      body: JSON.stringify({ on: true }),
    });
    assert.equal(badHost.status, 403);
  } finally {
    overlay.ws.close();
    panel.ws.close();
    await cleanup();
  }
});

test("POST /api/llm-test while one is running gets 409 and frees the slot afterwards", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const fake = makeAdmin({
    testLlm: async () => {
      calls++;
      await gate;
      return { ok: true, text: "Oi!", expression: "neutro" };
    },
  });
  const { port, cleanup } = await setup(fake.admin);
  try {
    const first = httpRequest(port, "/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await settle(40);
    const second = await httpRequest(port, "/api/llm-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(second.status, 409);
    assert.deepEqual(JSON.parse(second.body), { error: "teste em andamento" });
    release();
    const firstRes = await first;
    assert.equal(firstRes.status, 200);

    const third = await httpRequest(port, "/api/llm-test", {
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

test("viewer routes list, forget and clear with admin, validate key and keep POST guards", async () => {
  const keys = new Set(["twitch:u1", "twitch:u2"]);
  let cleared = 0;
  const fake = makeAdmin({
    viewers: {
      list: () => [
        {
          key: "twitch:u1",
          platform: "twitch",
          userId: "u1",
          user: "Ana",
          firstSeen: 1000,
          lastSeen: 2000,
          lives: 2,
          messages: 3,
          notes: ["joga Valorant"],
        },
      ],
      forget: (key) => keys.delete(key),
      clear: () => {
        cleared++;
        keys.clear();
      },
    },
  });
  const { port, cleanup } = await setup(fake.admin);
  try {
    const list = await httpRequest(port, "/api/viewers");
    assert.equal(list.status, 200);
    assert.deepEqual(JSON.parse(list.body), {
      viewers: [
        {
          key: "twitch:u1",
          platform: "twitch",
          userId: "u1",
          user: "Ana",
          firstSeen: 1000,
          lastSeen: 2000,
          lives: 2,
          messages: 3,
          notes: ["joga Valorant"],
        },
      ],
    });

    for (const body of [{ key: 5 }, { key: "" }, { key: "   " }, {}, { key: null }]) {
      const bad = await httpRequest(port, "/api/viewers/forget", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }
    const textPlain = await httpRequest(port, "/api/viewers/forget", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ key: "twitch:u1" }),
    });
    assert.equal(textPlain.status, 415);
    const badHost = await httpRequest(port, "/api/viewers/clear", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "evil.example" },
      body: "{}",
    });
    assert.equal(badHost.status, 403);
    const big = await httpRequest(port, "/api/viewers/clear", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(big.status, 413);
    assert.equal(keys.size, 2, "nada foi removido nos pedidos inválidos");

    const forget = await httpRequest(port, "/api/viewers/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "twitch:u1" }),
    });
    assert.equal(forget.status, 200);
    assert.deepEqual(JSON.parse(forget.body), { ok: true, removed: true });
    const again = await httpRequest(port, "/api/viewers/forget", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "twitch:u1" }),
    });
    assert.deepEqual(JSON.parse(again.body), { ok: true, removed: false });

    const clear = await httpRequest(port, "/api/viewers/clear", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(clear.status, 200);
    assert.deepEqual(JSON.parse(clear.body), { ok: true });
    assert.equal(cleared, 1);
    assert.equal(keys.size, 0);
  } finally {
    await cleanup();
  }
});

test("POST /api/alert-test returns 202 and sends the fixed test alert to the pipeline, with usual guards", async () => {
  const alerts: Array<Record<string, unknown>> = [];
  const overlayRoot = makeOverlayRoot();
  const pipeline = {
    handle: () => {},
    alert: (alert: { platform: string; kind: string; user: string; amount?: number; message?: string }) => {
      alerts.push({ ...alert });
    },
    setMuted: () => {},
    setAfk: () => {},
    state: () => ({ muted: false, afk: false, log: [] }),
  };
  const server = await startServer({ port: 0, pipeline, overlayRoot });
  try {
    const res = await httpRequest(server.port, "/api/alert-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(res.status, 202);
    assert.deepEqual(JSON.parse(res.body), { ok: true });
    assert.deepEqual(alerts, [
      { platform: "twitch", kind: "sub", user: "Teste", message: "Testando os alertas!" },
    ]);

    const noType = await httpRequest(server.port, "/api/alert-test", { method: "POST", body: "{}" });
    assert.equal(noType.status, 415);
    const textType = await httpRequest(server.port, "/api/alert-test", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    assert.equal(textType.status, 415);
    const badJson = await httpRequest(server.port, "/api/alert-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{oops",
    });
    assert.equal(badJson.status, 400);
    const big = await httpRequest(server.port, "/api/alert-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(17 * 1024) }),
    });
    assert.equal(big.status, 413);
    const badHost = await httpRequest(server.port, "/api/alert-test", {
      method: "POST",
      headers: { Host: "evil.example", "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(badHost.status, 403);
    assert.equal(alerts.length, 1);
  } finally {
    await server.close();
    rmSync(dirname(overlayRoot), { recursive: true, force: true });
  }
});

test("POST /api/config com revisão antiga responde 409 e não grava; sem revisão vale como antes", async () => {
  const fake = makeAdmin({ revision: () => "r2" });
  const { port, cleanup } = await setup(fake.admin);
  const post = (body: unknown) =>
    httpRequest(port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const stale = await post({ config: {}, revision: "r1" });
    assert.equal(stale.status, 409);
    assert.deepEqual(JSON.parse(stale.body), {
      error: "As configurações mudaram em outra aba. Recarregue a página e refaça a alteração.",
    });
    assert.equal(fake.state.savedCalls, 0);
    assert.equal((await post({ config: {}, revision: "r2" })).status, 200);
    assert.equal((await post({ config: {} })).status, 200);
    assert.equal(fake.state.savedCalls, 2);
    assert.equal(JSON.parse((await httpRequest(port, "/api/config")).body).revision, "r2");
    assert.equal(JSON.parse((await httpRequest(port, "/api/state")).body).revision, "r2");
  } finally {
    await cleanup();
  }
});

test("POST /api/alert-test returns 200 ok:false when muted or alerts are disabled without calling pipeline.alert", async () => {
  const alerts: Array<Record<string, unknown>> = [];
  let muted = true;
  let alertsEnabled = true;
  const overlayRoot = makeOverlayRoot();
  const baseAdmin = makeAdmin();
  const admin: ServerAdmin = {
    ...baseAdmin.admin,
    getConfig: () => {
      const result = baseAdmin.admin.getConfig();
      result.config.alerts.enabled = alertsEnabled;
      return result;
    },
  };
  const pipeline = {
    handle: () => {},
    alert: (alert: { platform: string; kind: string; user: string; amount?: number; message?: string }) => {
      alerts.push({ ...alert });
    },
    setMuted: () => {},
    setAfk: () => {},
    state: () => ({ muted, afk: false, log: [] }),
  };
  const server = await startServer({ port: 0, pipeline, overlayRoot, admin });
  const send = () =>
    httpRequest(server.port, "/api/alert-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  try {
    const mutedRes = await send();
    assert.equal(mutedRes.status, 200);
    assert.deepEqual(JSON.parse(mutedRes.body), {
      ok: false,
      reason: "muted",
      message: "O assistente está silenciado. Desligue Silenciar para testar o alerta.",
    });
    assert.equal(alerts.length, 0);

    muted = false;
    alertsEnabled = false;
    const offRes = await send();
    assert.equal(offRes.status, 200);
    assert.deepEqual(JSON.parse(offRes.body), {
      ok: false,
      reason: "alerts_off",
      message: "Os alertas estão desligados em Configurações. Ligue Alertas para testar.",
    });
    assert.equal(alerts.length, 0);

    alertsEnabled = true;
    const okRes = await send();
    assert.equal(okRes.status, 202);
    assert.deepEqual(JSON.parse(okRes.body), { ok: true });
    assert.equal(alerts.length, 1);
  } finally {
    await server.close();
    rmSync(dirname(overlayRoot), { recursive: true, force: true });
  }
});
