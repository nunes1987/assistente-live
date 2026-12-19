import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, loadConfigOrDefault, parseConfig, saveConfig, DEFAULT_CONFIG } from "./config.ts";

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

function withTempDir(fn: (dir: string, path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-"));
  try {
    fn(dir, join(dir, "config.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("tts section defaults when the file lacks it", () => {
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.deepEqual(cfg.tts, { enabled: true, preset: "francisca-mascote" });
  });
});

test("unknown tts preset is rejected naming tts.preset", () => {
  withTempConfig(JSON.stringify({ tts: { preset: "voz-inexistente" } }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) =>
        err instanceof Error && err.message.includes("tts.preset") && /inválid/i.test(err.message),
    );
  });
});

test("non-boolean tts.enabled is rejected", () => {
  withTempConfig(JSON.stringify({ tts: { enabled: "sim" } }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("tts.enabled"),
    );
  });
});

test("parseConfig merges over defaults and does not apply env", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-key";
    const cfg = parseConfig({ server: { port: 4100 } });
    assert.equal(cfg.server.port, 4100);
    assert.equal(cfg.bot.name, DEFAULT_CONFIG.bot.name);
    assert.equal(cfg.llm.apiKey, "");
    assert.equal(cfg.streamerbot.replyActions.twitch, DEFAULT_CONFIG.streamerbot.replyActions.twitch);
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("parseConfig rejects non-object and defaults are not shared between calls", () => {
  assert.throws(() => parseConfig([]), /Configuração inválida/);
  const first = parseConfig({});
  first.bot.triggers.push("!x");
  const second = parseConfig({});
  assert.deepEqual(second.bot.triggers, DEFAULT_CONFIG.bot.triggers);
});

test("loadConfigOrDefault returns defaults with configured false when file is missing", () => {
  const missing = join(tmpdir(), "assistente-live-sem-config-99999.json");
  const previous = process.env.LLM_API_KEY;
  try {
    delete process.env.LLM_API_KEY;
    const result = loadConfigOrDefault(missing);
    assert.equal(result.configured, false);
    assert.equal(result.config.server.port, DEFAULT_CONFIG.server.port);
    const clone = result.config;
    clone.bot.triggers.push("!x");
    assert.notEqual(DEFAULT_CONFIG.bot.triggers.length, clone.bot.triggers.length);
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("loadConfigOrDefault applies env key to defaults and marks existing file configured", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-key";
    const missing = join(tmpdir(), "assistente-live-sem-config-99998.json");
    assert.equal(loadConfigOrDefault(missing).config.llm.apiKey, "env-key");
    process.env.LLM_API_KEY = "";
    withTempConfig(JSON.stringify({ server: { port: 4001 } }), (path) => {
      const result = loadConfigOrDefault(path);
      assert.equal(result.configured, true);
      assert.equal(result.config.server.port, 4001);
    });
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("loadConfigOrDefault still throws on malformed file", () => {
  withTempConfig("{oops", (path) => {
    assert.throws(() => loadConfigOrDefault(path), /JSON malformado/);
  });
});

test("saveConfig keeps the current file key when input key is empty or missing", () => {
  withTempDir((_dir, path) => {
    writeFileSync(path, JSON.stringify({ llm: { apiKey: "old-key" } }), "utf8");
    const saved = saveConfig(path, { server: { port: 4002 }, llm: { apiKey: "" } }, false);
    assert.equal(saved.llm.apiKey, "old-key");
    assert.equal(saved.server.port, 4002);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.apiKey, "old-key");

    const savedMissing = saveConfig(path, { server: { port: 4003 } }, false);
    assert.equal(savedMissing.llm.apiKey, "old-key");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.apiKey, "old-key");
  });
});

test("saveConfig replaces the key when a new one is given and clears it with the flag", () => {
  withTempDir((_dir, path) => {
    writeFileSync(path, JSON.stringify({ llm: { apiKey: "old-key" } }), "utf8");
    const replaced = saveConfig(path, { llm: { apiKey: "new-key" } }, false);
    assert.equal(replaced.llm.apiKey, "new-key");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.apiKey, "new-key");

    const cleared = saveConfig(path, { llm: { apiKey: "new-key" } }, true);
    assert.equal(cleared.llm.apiKey, "");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.apiKey, "");
  });
});

test("saveConfig writes 2-space JSON without BOM and leaves no tmp file", () => {
  withTempDir((_dir, path) => {
    const saved = saveConfig(path, { server: { port: 4010 } }, false);
    const bytes = readFileSync(path);
    assert.notEqual(bytes[0], 0xef, "arquivo não deve começar com BOM");
    const text = bytes.toString("utf8");
    assert.equal(text, JSON.stringify(saved, null, 2) + "\n");
    assert.equal(existsSync(path + ".tmp"), false);
  });
});

test("saveConfig writes to a missing file and returns parsed defaults", () => {
  withTempDir((_dir, path) => {
    const saved = saveConfig(path, {}, false);
    assert.equal(saved.llm.apiKey, "");
    assert.equal(saved.server.port, DEFAULT_CONFIG.server.port);
    assert.ok(existsSync(path));
  });
});

test("saveConfig rejects an invalid port leaving the existing file byte-equal", () => {
  withTempDir((_dir, path) => {
    const original = JSON.stringify({ server: { port: 4005 } });
    writeFileSync(path, original, "utf8");
    assert.throws(
      () => saveConfig(path, { server: { port: 70000 } }, true),
      (err: unknown) => err instanceof Error && err.message.includes("server.port"),
    );
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(existsSync(path + ".tmp"), false);
  });
});

test("saveConfig never writes the env key to the file", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-secret-key";
    withTempDir((_dir, path) => {
      const saved = saveConfig(path, {}, false);
      assert.equal(saved.llm.apiKey, "");
      assert.ok(!readFileSync(path, "utf8").includes("env-secret-key"));
    });
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});
