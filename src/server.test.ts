import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import WebSocket from "ws";
import { DEFAULT_CONFIG } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import { startServer } from "./server.ts";
import type { StartedServer } from "./server.ts";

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
  writeFileSync(join(root, "index.html"), "<!doctype html><html><body>overlay</body></html>");
  writeFileSync(join(root, "panel.html"), "<!doctype html><html><body>painel</body></html>");
  writeFileSync(join(root, "style.css"), "body{margin:0}");
  writeFileSync(join(root, "dist", "overlay.js"), "console.log('ok');");
  writeFileSync(join(root, "sprites", "neutro-0.svg"), "<svg></svg>");
  writeFileSync(join(root, "config.json"), "{}");
  writeFileSync(join(base, "package.json"), '{"secret":true}');
  writeFileSync(join(base, "notes.txt"), "fora");
  return root;
}

async function setup(): Promise<{ server: StartedServer; port: number; cleanup: () => Promise<void> }> {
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
    now: () => 0,
  });
  server = await startServer({ port: 0, pipeline, overlayRoot });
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
    assert.deepEqual(JSON.parse(before.body), { muted: false, log: [] });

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
