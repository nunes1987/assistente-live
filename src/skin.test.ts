import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "./config.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import { startServer } from "./server.ts";

function httpGet(port: number, path: string): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("skin override e servida antes de overlay/sprites, com fallback e travessia bloqueada", async () => {
  const base = mkdtempSync(join(tmpdir(), "al-skin-"));
  const overlayRoot = join(base, "overlay");
  const skinDir = join(base, "skin");
  mkdirSync(join(overlayRoot, "sprites"), { recursive: true });
  mkdirSync(join(skinDir, "sub"), { recursive: true });
  const overlayPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
  const skinPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]);
  const outsidePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 3]);
  writeFileSync(join(overlayRoot, "sprites", "feliz-0.png"), overlayPng);
  writeFileSync(join(overlayRoot, "sprites", "neutro-0.png"), overlayPng);
  writeFileSync(join(skinDir, "feliz-0.png"), skinPng);
  writeFileSync(join(skinDir, "sub", "pensando-0.png"), outsidePng);
  writeFileSync(join(base, "secret.png"), outsidePng);
  const config = structuredClone(DEFAULT_CONFIG);
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => ({ text: "oi", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "",
    now: () => 0,
    setTimer: () => 0,
  });
  const server = await startServer({ port: 0, pipeline, overlayRoot, skinDir });
  try {
    const override = await httpGet(server.port, "/sprites/feliz-0.png");
    assert.equal(override.status, 200);
    assert.equal(override.headers["content-type"], "image/png");
    assert.deepEqual(override.body, skinPng);

    const fallback = await httpGet(server.port, "/sprites/neutro-0.png");
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers["content-type"], "image/png");
    assert.deepEqual(fallback.body, overlayPng);

    const missing = await httpGet(server.port, "/sprites/bravo-0.png");
    assert.equal(missing.status, 404);

    for (const path of [
      "/sprites/../secret.png",
      "/sprites/%2e%2e%2fsecret.png",
      "/sprites/..%5csecret.png",
      "/sprites/sub/pensando-0.png",
      "/sprites/sub%2fpensando-0.png",
      "/sprites/%2e%2e%2fsecret.png",
    ]) {
      const res = await httpGet(server.port, path);
      assert.equal(res.status, 404, path);
    }
  } finally {
    await server.close();
    rmSync(base, { recursive: true, force: true });
  }
});

test("skin: link simbólico para fora da pasta cai para overlay/sprites; link interno continua valendo", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "al-skin-link-"));
  const overlayRoot = join(base, "overlay");
  const skinDir = join(base, "skin");
  mkdirSync(join(overlayRoot, "sprites"), { recursive: true });
  mkdirSync(skinDir, { recursive: true });
  const overlayPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
  const skinPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]);
  const outsidePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]);
  writeFileSync(join(overlayRoot, "sprites", "feliz-0.png"), overlayPng);
  writeFileSync(join(overlayRoot, "sprites", "neutro-0.png"), overlayPng);
  writeFileSync(join(base, "fora.png"), outsidePng);
  writeFileSync(join(skinDir, "real.png"), skinPng);
  try {
    symlinkSync(join(base, "fora.png"), join(skinDir, "feliz-0.png"), "file");
    symlinkSync(join(skinDir, "real.png"), join(skinDir, "neutro-0.png"), "file");
  } catch (err) {
    rmSync(base, { recursive: true, force: true });
    t.skip(`sem privilégio para criar link simbólico neste sistema: ${(err as NodeJS.ErrnoException).code ?? err}`);
    return;
  }
  const config = structuredClone(DEFAULT_CONFIG);
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => ({ text: "oi", expression: "feliz" }) },
    moderation: createModeration(config.moderation, () => 0),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "",
    now: () => 0,
    setTimer: () => 0,
  });
  const server = await startServer({ port: 0, pipeline, overlayRoot, skinDir });
  try {
    const escape = await httpGet(server.port, "/sprites/feliz-0.png");
    assert.equal(escape.status, 200);
    assert.deepEqual(escape.body, overlayPng, "link para fora da skin não pode ser servido");

    const interno = await httpGet(server.port, "/sprites/neutro-0.png");
    assert.equal(interno.status, 200);
    assert.deepEqual(interno.body, skinPng, "link dentro da skin continua valendo");
  } finally {
    await server.close();
    rmSync(base, { recursive: true, force: true });
  }
});
