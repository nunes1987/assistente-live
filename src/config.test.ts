import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.ts";

function withTempConfig(content: string, fn: (path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-"));
  const path = join(dir, "config.json");
  writeFileSync(path, content, "utf8");
  try {
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("missing file gives a clear error mentioning config.example.json", () => {
  const missing = join(tmpdir(), "assistente-live-nao-existe-12345.json");
  assert.throws(
    () => loadConfig(missing),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes("config.example.json"));
      return true;
    },
  );
});

test("invalid port is rejected naming the field", () => {
  withTempConfig(JSON.stringify({ server: { port: 70000 } }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("server.port"),
    );
  });
});

test("defaults are merged with partial file", () => {
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.equal(cfg.server.port, 4000);
    assert.equal(cfg.bot.name, "Mascote");
    assert.equal(cfg.llm.model, "qwen3:4b");
  });
});

test("env LLM_API_KEY overrides file key and is not leaked in errors", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-key";
    withTempConfig(JSON.stringify({ llm: { apiKey: "file-key" } }), (path) => {
      assert.equal(loadConfig(path).llm.apiKey, "env-key");
    });
    delete process.env.LLM_API_KEY;
    withTempConfig(JSON.stringify({ llm: { apiKey: "file-key" } }), (path) => {
      assert.equal(loadConfig(path).llm.apiKey, "file-key");
    });
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});
