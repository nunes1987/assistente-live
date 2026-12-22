import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { createServer as createNetServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { DEFAULT_CONFIG, loadConfigOrDefault, parseConfig, saveConfig as saveConfigFile } from "./config.ts";
import type { Config } from "./config.ts";
import { shouldRestart } from "./index.ts";
import { nextStatus } from "./streamerbot.ts";
import { startServer } from "./server.ts";
import type { AdminStreamerbotStatus, ServerAdmin, ServerPipeline, StartedServer } from "./server.ts";
import { buildSystemPrompt } from "./llm.ts";
import { fallbackPersona } from "./persona.ts";
import type { Expression } from "./llm.ts";
import type { ChatMessage, LogEntry } from "./pipeline.ts";

const FILE_KEY = "sk-test-FAKE-FILE-123";
const ENV_KEY = "sk-test-FAKE-ENV-456";
const APP_PATH = fileURLToPath(new URL("./app.ts", import.meta.url));

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "al-onboarding-test-"));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validConfig(): Config {
  return structuredClone(DEFAULT_CONFIG);
}

function configWith(change: (config: Config) => void): Config {
  const config = validConfig();
  change(config);
  return config;
}

function withEnvKey<T>(value: string | undefined, fn: () => T): T {
  const previous = process.env.LLM_API_KEY;
  const previousSearch = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  if (value === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
    if (previousSearch === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previousSearch;
  }
}

async function withEnvKeyAsync<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.LLM_API_KEY;
  const previousSearch = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  if (value === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = value;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
    if (previousSearch === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previousSearch;
  }
}

function writeConfigFile(path: string, config: Config): Buffer {
  writeFileSync(path, JSON.stringify(config, null, 2), "utf8");
  return readFileSync(path);
}

function readStoredKey(path: string): string {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { llm?: { apiKey?: unknown; profiles?: Array<{ apiKey: string }> } };
    if (parsed.llm?.profiles?.length) return parsed.llm.profiles![0].apiKey;
    return typeof parsed.llm?.apiKey === "string" ? parsed.llm.apiKey : "";
  } catch {
    return "";
  }
}

function assertNoBom(bytes: Buffer): void {
  assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), "arquivo começa com BOM");
}

interface InvalidCase {
  name: string;
  field: RegExp;
  build: (base: Config) => unknown;
}

const invalidConfigs: InvalidCase[] = [
  { name: "porta 0", field: /port/i, build: (c) => ({ ...c, server: { port: 0 } }) },
  { name: "porta string", field: /port/i, build: (c) => ({ ...c, server: { port: "abc" } }) },
  { name: "triggers vazio", field: /triggers/i, build: (c) => ({ ...c, bot: { ...c.bot, triggers: [] } }) },
  { name: "baseUrl ftp", field: /baseUrl/i, build: (c) => ({ ...c, llm: { ...c.llm, baseUrl: "ftp://x" } }) },
  {
    name: "triggers com tipo errado",
    field: /triggers/i,
    build: (c) => ({ ...c, bot: { ...c.bot, triggers: "!mascote" } }),
  },
  {
    name: "replyActions com tipo errado",
    field: /replyActions|twitch/i,
    build: (c) => ({
      ...c,
      streamerbot: { ...c.streamerbot, replyActions: { twitch: 123, youtube: "y", kick: "k" } },
    }),
  },
  {
    name: "blocklist com tipo errado",
    field: /blocklist/i,
    build: (c) => ({ ...c, moderation: { ...c.moderation, blocklist: "x" } }),
  },
  {
    name: "porta do streamerbot com tipo errado",
    field: /port/i,
    build: (c) => ({ ...c, streamerbot: { ...c.streamerbot, port: "8080" } }),
  },
];

function assertPortugueseFieldError(body: string, field: RegExp): void {
  const parsed = JSON.parse(body) as { error?: unknown };
  assert.equal(typeof parsed.error, "string", "erro deve ser string");
  const error = parsed.error as string;
  assert.match(error, field, `mensagem deveria citar o campo: ${error}`);
  assert.match(error, /inválid/i, `mensagem deveria estar em português: ${error}`);
}

interface TestResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  json(): unknown;
}

function httpCall(
  port: number,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: string } = {},
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    const body = options.body;
    if (body !== undefined && headers["Content-Length"] === undefined) {
      headers["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: text,
          json: () => JSON.parse(text),
        });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function postJson(
  port: number,
  path: string,
  value: unknown,
  headers: Record<string, string> = {},
): Promise<TestResponse> {
  return httpCall(port, "POST", path, {
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(value),
  });
}

function assertNoCors(response: TestResponse): void {
  assert.equal(response.headers["access-control-allow-origin"], undefined, "não deve enviar CORS");
}

interface FakePipeline extends ServerPipeline {
  handled: ChatMessage[];
}

function createFakePipeline(): FakePipeline {
  let muted = false;
  let afk = false;
  const log: LogEntry[] = [];
  const handled: ChatMessage[] = [];
  return {
    handled,
    handle(msg) {
      handled.push(msg);
      log.push({
        time: new Date().toISOString(),
        kind: "in",
        platform: msg.platform,
        user: msg.user,
        text: msg.text,
      });
    },
    setMuted(value) {
      muted = value;
    },
    setAfk(value) {
      afk = value;
    },
    state() {
      return { muted, afk, log: log.slice() };
    },
  };
}

async function withServer(
  admin: ServerAdmin | undefined,
  fn: (ctx: { port: number; server: StartedServer; pipeline: FakePipeline }) => Promise<void>,
): Promise<void> {
  const pipeline = createFakePipeline();
  const server = await startServer({ port: 0, pipeline, admin });
  try {
    await fn({ port: server.port, server, pipeline });
  } finally {
    await server.close();
  }
}

type TestLlmResult = { ok: true; text: string; expression: Expression } | { ok: false; error: string };

function buildAdmin(options: {
  dir: string;
  status?: AdminStreamerbotStatus;
  testLlm?: () => Promise<TestLlmResult>;
  envKey?: string;
}): ServerAdmin {
  const cfgPath = join(options.dir, "config.json");
  return {
    configured() {
      return existsSync(cfgPath);
    },
    streamerbotStatus() {
      return options.status ?? "disabled";
    },
    getConfig() {
      const loaded = loadConfigOrDefault(cfgPath);
      const fileKey = readStoredKey(cfgPath);
      return {
        config: { ...loaded.config, llm: { ...loaded.config.llm, apiKey: "" } },
        hasApiKey: fileKey !== "",
        apiKeyFromEnv: (options.envKey ?? process.env.LLM_API_KEY ?? "") !== "",
        searchKeyFromEnv: (process.env.TAVILY_API_KEY ?? "") !== "",
        configured: loaded.configured,
      };
    },
    saveConfig(input, clearApiKey) {
      const saved = saveConfigFile(cfgPath, input, clearApiKey);
      return { panelUrl: `http://127.0.0.1:${saved.server.port}/panel` };
    },
    testLlm: options.testLlm ?? (async () => ({ ok: true, text: "oi", expression: "feliz" as const })),
    getPersona: () => "",
    savePersona: () => {},
    onSaved() {},
  };
}

// ---------- config.ts ----------

test("parseConfig mescla sobre os padrões e ignora LLM_API_KEY do ambiente", () => {
  const raw = validConfig();
  raw.server.port = 4010;
  raw.llm.model = "outro-modelo";
  raw.llm.apiKey = "";
  withEnvKey(ENV_KEY, () => {
    const parsed = parseConfig(raw);
    assert.equal(parsed.server.port, 4010);
    assert.equal(parsed.llm.model, "outro-modelo");
    assert.equal(parsed.llm.apiKey, "");
    assert.deepEqual(parsed.streamerbot.replyActions, DEFAULT_CONFIG.streamerbot.replyActions);
  });
});

test("loadConfigOrDefault sem arquivo devolve padrões, configured false e não muta os padrões entre chamadas", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    const defaultsSnapshot = structuredClone(DEFAULT_CONFIG);
    const snapshot = structuredClone(DEFAULT_CONFIG);
    snapshot.tts.enabled = false;
    snapshot.voice.enabled = false;
    snapshot.search.enabled = false;
    snapshot.alerts.enabled = false;
    snapshot.memory.enabled = false;
    snapshot.memory.notes = false;
    snapshot.spontaneous.enabled = false;
    snapshot.obs.enabled = false;
    const { baseUrl, model, apiKey } = snapshot.llm;
    snapshot.llm.profiles = [{ id: "padrao", name: "Minha IA", baseUrl, model, apiKey }];
    withEnvKey(undefined, () => {
      const first = loadConfigOrDefault(cfgPath);
      assert.equal(first.configured, false);
      assert.deepEqual(first.config, snapshot);
      assert.ok(!existsSync(cfgPath), "não deve criar config.json");
      first.config.server.port = 1234;
      first.config.bot.triggers.push("!outro");
      first.config.moderation.blocklist.push("bad");
      const second = loadConfigOrDefault(cfgPath);
      assert.deepEqual(second.config, snapshot);
      assert.deepEqual(DEFAULT_CONFIG, defaultsSnapshot);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfigOrDefault aplica LLM_API_KEY do ambiente quando o arquivo falta e não grava nada", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    withEnvKey(ENV_KEY, () => {
      const loaded = loadConfigOrDefault(cfgPath);
      assert.equal(loaded.configured, false);
      assert.equal(loaded.config.llm.apiKey, ENV_KEY);
      assert.ok(!existsSync(cfgPath));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfigOrDefault lança em JSON malformado ou campo inválido e não reescreve o arquivo", () => {
  const dir = makeTempDir();
  try {
    const malformed = join(dir, "malformed.json");
    writeFileSync(malformed, "{ isso não é json", "utf8");
    const malformedBefore = readFileSync(malformed);
    assert.throws(() => loadConfigOrDefault(malformed), Error);
    assert.ok(readFileSync(malformed).equals(malformedBefore));

    const invalid = join(dir, "invalid.json");
    const invalidBefore = writeConfigFile(invalid, configWith((c) => { c.server.port = 0; }));
    assert.throws(() => loadConfigOrDefault(invalid), /inválid/i);
    assert.ok(readFileSync(invalid).equals(invalidBefore));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfigOrDefault com arquivo válido devolve configured true e mescla sobre os padrões", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    writeFileSync(cfgPath, JSON.stringify({ ...validConfig(), server: { port: 4002 } }), "utf8");
    withEnvKey(undefined, () => {
      const loaded = loadConfigOrDefault(cfgPath);
      assert.equal(loaded.configured, true);
      assert.equal(loaded.config.server.port, 4002);
      assert.equal(loaded.config.bot.name, DEFAULT_CONFIG.bot.name);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveConfig grava UTF-8 sem BOM, JSON de 2 espaços com quebra final e não deixa config.json.tmp", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    const config = configWith((c) => {
      c.llm.apiKey = FILE_KEY;
      c.server.port = 4020;
    });
    withEnvKey(undefined, () => {
      const saved = saveConfigFile(cfgPath, config, false);
      assert.equal(saved.server.port, 4020);
    });
    const bytes = readFileSync(cfgPath);
    assertNoBom(bytes);
    const text = bytes.toString("utf8");
    const parsed = JSON.parse(text) as Config;
    assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`);
    assert.equal(parsed.server.port, 4020);
    assert.equal(parsed.llm.profiles![0].apiKey, FILE_KEY);
    assert.ok(!existsSync(join(dir, "config.json.tmp")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveConfig mantém, substitui e limpa a chave gravada e nunca grava a chave do ambiente", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    writeConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = FILE_KEY; }));
    withEnvKey(ENV_KEY, () => {
      saveConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = ""; }), false);
      assert.equal(readStoredKey(cfgPath), FILE_KEY);

      const missing = validConfig();
      delete (missing.llm as Partial<Config["llm"]>).apiKey;
      saveConfigFile(cfgPath, missing, false);
      assert.equal(readStoredKey(cfgPath), FILE_KEY);

      saveConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = "sk-test-FAKE-NEW-1"; }), false);
      assert.equal(readStoredKey(cfgPath), "sk-test-FAKE-NEW-1");

      saveConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = "sk-test-FAKE-NEW-2"; }), true);
      assert.equal(readStoredKey(cfgPath), "");
      assert.ok(!readFileSync(cfgPath, "utf8").includes(ENV_KEY));
    });

    const fresh = join(dir, "fresh.json");
    withEnvKey(ENV_KEY, () => {
      saveConfigFile(fresh, configWith((c) => { c.llm.apiKey = ""; }), false);
    });
    assert.equal(readStoredKey(fresh), "");
    assert.ok(!readFileSync(fresh, "utf8").includes(ENV_KEY));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveConfig rejeita entradas inválidas com erro em português citando o campo e não toca no arquivo", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    writeConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = FILE_KEY; }));
    const before = readFileSync(cfgPath);
    for (const invalid of invalidConfigs) {
      assert.throws(
        () => saveConfigFile(cfgPath, invalid.build(validConfig()), false),
        (err: unknown) => {
          assert.ok(err instanceof Error, invalid.name);
          assert.match(err.message, invalid.field, invalid.name);
          assert.match(err.message, /inválid/i, invalid.name);
          return true;
        },
        invalid.name,
      );
      assert.ok(readFileSync(cfgPath).equals(before), `arquivo mudou em: ${invalid.name}`);
      assert.ok(!existsSync(join(dir, "config.json.tmp")), `tmp sobrou em: ${invalid.name}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveConfig trata config.json existente malformado como sem chave (decisão 0002)", () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    writeFileSync(cfgPath, "{ quebrado", "utf8");
    saveConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = ""; c.server.port = 4030; }), false);
    const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as Config;
    assert.equal(parsed.llm.profiles![0].apiKey, "");
    assert.equal(parsed.server.port, 4030);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- supervisor / streamerbot ----------

test("shouldRestart só reinicia no código 75", () => {
  assert.equal(shouldRestart(75), true);
  for (const code of [0, 1, 74, 76, null]) {
    assert.equal(shouldRestart(code), false, String(code));
  }
});

test("nextStatus segue as transições do contrato", () => {
  assert.equal(nextStatus("connecting", "connect"), "connected");
  assert.equal(nextStatus("connecting", "disconnect"), "disconnected");
  assert.equal(nextStatus("connecting", "error"), "connecting");
  assert.equal(nextStatus("connected", "disconnect"), "disconnected");
  assert.equal(nextStatus("connected", "error"), "connected");
  assert.equal(nextStatus("disconnected", "error"), "disconnected");
});

// ---------- HTTP routes (port 0 + in-memory doubles) ----------

test("GET /api/config não vaza a chave do arquivo nem a do ambiente e informa as flags", async () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    writeConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = FILE_KEY; c.server.port = 4001; }));
    await withEnvKeyAsync(ENV_KEY, async () => {
      await withServer(buildAdmin({ dir }), async ({ port }) => {
        const res = await httpCall(port, "GET", "/api/config");
        assert.equal(res.status, 200);
        assertNoCors(res);
        assert.ok(!res.body.includes(FILE_KEY), "resposta vazou a chave do arquivo");
        assert.ok(!res.body.includes(ENV_KEY), "resposta vazou a chave do ambiente");
        const data = res.json() as {
          config: Config;
          hasApiKey: boolean;
          apiKeyFromEnv: boolean;
          configured: boolean;
        };
        assert.equal(data.config.llm.apiKey, "");
        assert.equal(data.hasApiKey, true);
        assert.equal(data.apiKeyFromEnv, true);
        assert.equal(data.configured, true);
        assert.equal(data.config.server.port, 4001);
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GET /api/config sem arquivo devolve configured false e padrões sem criar config.json", async () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    await withEnvKeyAsync(undefined, async () => {
      await withServer(buildAdmin({ dir }), async ({ port }) => {
        const res = await httpCall(port, "GET", "/api/config");
        assert.equal(res.status, 200);
        assertNoCors(res);
        const data = res.json() as {
          config: Config;
          hasApiKey: boolean;
          apiKeyFromEnv: boolean;
          configured: boolean;
        };
        assert.equal(data.config.llm.apiKey, "");
        assert.equal(data.hasApiKey, false);
        assert.equal(data.apiKeyFromEnv, false);
        assert.equal(data.configured, false);
        assert.equal(data.config.server.port, DEFAULT_CONFIG.server.port);
        assert.ok(!existsSync(cfgPath));
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/config mantém, troca e limpa a chave e responde com panelUrl na porta nova", async () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    writeConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = FILE_KEY; c.server.port = 4001; }));
    await withEnvKeyAsync(ENV_KEY, async () => {
      await withServer(buildAdmin({ dir }), async ({ port }) => {
        const keepConfig = configWith((c) => { c.llm.apiKey = ""; c.server.port = 4567; });
        const keepRes = await postJson(port, "/api/config", { config: keepConfig });
        assert.equal(keepRes.status, 200);
        assertNoCors(keepRes);
        assert.deepEqual(keepRes.json(), {
          restarting: true,
          panelUrl: "http://127.0.0.1:4567/panel",
        });
        assert.ok(!keepRes.body.includes(FILE_KEY));
        const keepRaw = readFileSync(cfgPath);
        assertNoBom(keepRaw);
        const keepText = keepRaw.toString("utf8");
        const keepParsed = JSON.parse(keepText) as Config;
        assert.equal(keepText, `${JSON.stringify(keepParsed, null, 2)}\n`);
        assert.equal(keepParsed.llm.profiles![0].apiKey, FILE_KEY);
        assert.equal(keepParsed.server.port, 4567);
        assert.ok(!keepText.includes(ENV_KEY));
        assert.ok(!existsSync(join(dir, "config.json.tmp")));

        const replaceConfig = configWith((c) => { c.llm.apiKey = "sk-test-FAKE-NEW-1"; c.server.port = 4568; });
        const replaceRes = await postJson(port, "/api/config", { config: replaceConfig });
        assert.equal(replaceRes.status, 200);
        assert.deepEqual(replaceRes.json(), {
          restarting: true,
          panelUrl: "http://127.0.0.1:4568/panel",
        });
        const replaced = JSON.parse(readFileSync(cfgPath, "utf8")) as Config;
        assert.equal(replaced.llm.profiles![0].apiKey, "sk-test-FAKE-NEW-1");
        assert.equal(replaced.server.port, 4568);

        const clearConfig = configWith((c) => { c.llm.apiKey = "sk-test-FAKE-NEW-2"; c.server.port = 4569; });
        const clearRes = await postJson(port, "/api/config", { config: clearConfig, clearApiKey: true });
        assert.equal(clearRes.status, 200);
        assert.deepEqual(clearRes.json(), {
          restarting: true,
          panelUrl: "http://127.0.0.1:4569/panel",
        });
        const clearedText = readFileSync(cfgPath, "utf8");
        assert.equal((JSON.parse(clearedText) as Config).llm.profiles![0].apiKey, "");
        assert.ok(!clearedText.includes("sk-test-FAKE-NEW-2"));
        assert.ok(!clearedText.includes(ENV_KEY));
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/config inválido devolve 400 em português citando o campo e mantém o arquivo idêntico", async () => {
  const dir = makeTempDir();
  try {
    const cfgPath = join(dir, "config.json");
    const before = writeConfigFile(cfgPath, configWith((c) => { c.llm.apiKey = FILE_KEY; }));
    await withServer(buildAdmin({ dir }), async ({ port }) => {
      for (const invalid of invalidConfigs) {
        const res = await postJson(port, "/api/config", { config: invalid.build(validConfig()) });
        assert.equal(res.status, 400, invalid.name);
        assertNoCors(res);
        assertPortugueseFieldError(res.body, invalid.field);
        assert.ok(!res.body.includes(FILE_KEY), `mensagem vazou a chave em: ${invalid.name}`);
        assert.ok(readFileSync(cfgPath).equals(before), `arquivo mudou em: ${invalid.name}`);
        assert.ok(!existsSync(join(dir, "config.json.tmp")), `tmp sobrou em: ${invalid.name}`);
      }
      const badClear = await postJson(port, "/api/config", { config: validConfig(), clearApiKey: "yes" });
      assert.equal(badClear.status, 400);
      assertNoCors(badClear);
      assert.ok(readFileSync(cfgPath).equals(before));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/llm-test devolve 200 com ok true ou ok false conforme o admin", async () => {
  const dir = makeTempDir();
  try {
    await withServer(
      buildAdmin({
        dir,
        testLlm: async () => ({ ok: true, text: "oi", expression: "feliz" as const }),
      }),
      async ({ port }) => {
        const res = await postJson(port, "/api/llm-test", {});
        assert.equal(res.status, 200);
        assertNoCors(res);
        assert.deepEqual(res.json(), { ok: true, text: "oi", expression: "feliz" });
      },
    );
    await withServer(
      buildAdmin({
        dir,
        testLlm: async () => ({ ok: false, error: "falha ao chamar o modelo" }),
      }),
      async ({ port }) => {
        const res = await postJson(port, "/api/llm-test", {});
        assert.equal(res.status, 200);
        assertNoCors(res);
        assert.deepEqual(res.json(), {
          ok: false,
          error: "falha ao chamar o modelo",
          friendly: "falha ao chamar o modelo",
        });
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotas novas: Host errado 403, text/plain e form 415, >16 KB 413 e nunca CORS", async () => {
  const dir = makeTempDir();
  try {
    await withServer(buildAdmin({ dir }), async ({ port }) => {
      const wrongHostCalls: Array<[string, string, unknown]> = [
        ["GET", "/api/config", undefined],
        ["POST", "/api/config", { config: validConfig() }],
        ["POST", "/api/llm-test", {}],
      ];
      for (const [method, path, body] of wrongHostCalls) {
        for (const host of ["evil.example", `localhost:${port + 1}`, `127.0.0.1:${port + 1}`]) {
          const res = await httpCall(port, method, path, {
            headers: {
              Host: host,
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          assert.equal(res.status, 403, `${method} ${path} Host=${host}`);
          assertNoCors(res);
        }
      }

      for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
        for (const path of ["/api/config", "/api/llm-test"]) {
          const res = await httpCall(port, "POST", path, {
            headers: { "Content-Type": contentType },
            body: JSON.stringify({ config: validConfig() }),
          });
          assert.equal(res.status, 415, `${path} ${contentType}`);
          assertNoCors(res);
        }
      }

      const bigBody = JSON.stringify({ config: "x".repeat(17 * 1024) });
      for (const path of ["/api/config", "/api/llm-test"]) {
        const res = await httpCall(port, "POST", path, {
          headers: { "Content-Type": "application/json" },
          body: bigBody,
        });
        assert.equal(res.status, 413, path);
        assertNoCors(res);
      }

      const ok = await httpCall(port, "GET", "/api/config");
      assert.equal(ok.status, 200);
      assertNoCors(ok);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotas de admin respondem 404 quando admin não é fornecido", async () => {
  await withServer(undefined, async ({ port }) => {
    const getConfig = await httpCall(port, "GET", "/api/config");
    assert.equal(getConfig.status, 404);
    assertNoCors(getConfig);
    const postConfig = await postJson(port, "/api/config", { config: validConfig() });
    assert.equal(postConfig.status, 404);
    assertNoCors(postConfig);
    const llmTest = await postJson(port, "/api/llm-test", {});
    assert.equal(llmTest.status, 404);
    assertNoCors(llmTest);
  });
});

test("GET /api/state traz configured e streamerbot; sem admin usa true e disabled", async () => {
  await withServer(undefined, async ({ port }) => {
    const res = await httpCall(port, "GET", "/api/state");
    assert.equal(res.status, 200);
    assertNoCors(res);
    const state = res.json() as { muted: boolean; log: LogEntry[]; configured: boolean; streamerbot: string };
    assert.equal(state.configured, true);
    assert.equal(state.streamerbot, "disabled");
    assert.equal(state.muted, false);
    assert.deepEqual(state.log, []);
  });

  const dir = makeTempDir();
  try {
    const statuses: AdminStreamerbotStatus[] = ["disabled", "connecting", "connected", "disconnected"];
    for (const status of statuses) {
      await withServer(buildAdmin({ dir, status }), async ({ port }) => {
        const res = await httpCall(port, "GET", "/api/state");
        assert.equal(res.status, 200);
        assertNoCors(res);
        const state = res.json() as {
          muted: boolean;
          log: LogEntry[];
          configured: boolean;
          streamerbot: string;
        };
        assert.equal(state.configured, false, status);
        assert.equal(state.streamerbot, status, status);
      });
    }
    writeConfigFile(join(dir, "config.json"), validConfig());
    await withServer(buildAdmin({ dir, status: "connected" }), async ({ port }) => {
      const res = await httpCall(port, "GET", "/api/state");
      const state = res.json() as { configured: boolean; streamerbot: string };
      assert.equal(state.configured, true);
      assert.equal(state.streamerbot, "connected");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotas antigas /api/mute, /api/test e WS say continuam funcionando com admin", async () => {
  const dir = makeTempDir();
  try {
    await withServer(buildAdmin({ dir }), async ({ port, server, pipeline }) => {
      const mute = await postJson(port, "/api/mute", { muted: true });
      assert.equal(mute.status, 200);
      assertNoCors(mute);
      assert.deepEqual(mute.json(), { muted: true });
      assert.equal(pipeline.state().muted, true);
      const state = await httpCall(port, "GET", "/api/state");
      assert.equal((state.json() as { muted: boolean }).muted, true);

      const testRes = await postJson(port, "/api/test", { user: "ana", text: "oi" });
      assert.equal(testRes.status, 202);
      assert.equal(pipeline.handled.length, 1);
      assert.equal(pipeline.handled[0].platform, "teste");
      assert.equal(pipeline.handled[0].user, "ana");
      assert.equal(pipeline.handled[0].text, "oi");

      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      try {
        await new Promise<void>((resolve, reject) => {
          ws.once("open", () => resolve());
          ws.once("error", reject);
        });
        await delay(10);
        const message = new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("sem mensagem no overlay WS")), 3000);
          ws.once("message", (data) => {
            clearTimeout(timer);
            resolve(data.toString());
          });
        });
        server.broadcast({ type: "say", text: "olá", expression: "feliz" });
        assert.deepEqual(JSON.parse(await message), { type: "say", text: "olá", expression: "feliz" });
      } finally {
        ws.close();
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- real app integration (cwd under os.tmpdir, disabled Streamer.bot, fake local LLM) ----------

type FakeLlmMode = "ok" | "error" | "hold";

interface FakeLlmCall {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface FakeLlm {
  url: string;
  calls: FakeLlmCall[];
  setMode(mode: FakeLlmMode): void;
  release(): void;
  close(): Promise<void>;
}

async function startFakeLlm(): Promise<FakeLlm> {
  let mode: FakeLlmMode = "ok";
  let releaseResolve: (() => void) | null = null;
  const calls: FakeLlmCall[] = [];
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      calls.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const respond = (): void => {
        if (mode === "error") {
          const auth = req.headers.authorization ?? "";
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end(`falha upstream Authorization: ${auth} header`);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "[feliz] oi" } }] }));
      };
      if (mode === "hold") {
        const gate = new Promise<void>((resolve) => {
          releaseResolve = resolve;
        });
        void gate.then(respond);
        return;
      }
      respond();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fake LLM sem porta");
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    calls,
    setMode(next) {
      mode = next;
    },
    release() {
      if (releaseResolve) {
        const resolve = releaseResolve;
        releaseResolve = null;
        resolve();
      }
    },
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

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

function appConfig(options: { port: number; llmBaseUrl: string; apiKey?: string }): Config {
  const config = validConfig();
  config.server.port = options.port;
  config.streamerbot.enabled = false;
  config.llm.baseUrl = options.llmBaseUrl;
  config.llm.model = "modelo-fake";
  config.llm.apiKey = options.apiKey ?? "";
  config.llm.timeoutMs = 5000;
  return config;
}

interface RunningApp {
  port: number;
  panelUrl: string;
  child: ChildProcess;
  dir: string;
  configPath: string;
  exit: Promise<number | null>;
  stdout(): string;
  stop(): Promise<void>;
}

async function stopChild(child: ChildProcess, exit: Promise<number | null>): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    const stopped = await Promise.race([exit.then(() => true), delay(3000).then(() => false)]);
    if (!stopped) {
      child.kill("SIGKILL");
      await Promise.race([exit, delay(5000)]);
    }
  }
  assert.ok(child.exitCode !== null || child.signalCode !== null, "processo filho ficou órfão");
}

async function spawnApp(config: Config, envKey: string | undefined): Promise<RunningApp> {
  const dir = mkdtempSync(join(tmpdir(), "al-onboarding-app-"));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (envKey === undefined) delete env.LLM_API_KEY;
  else env.LLM_API_KEY = envKey;
  const child = spawn(process.execPath, [APP_PATH], {
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  let exited = false;
  const exit = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => {
      exited = true;
      resolve(code);
    });
  });
  const deadline = Date.now() + 15000;
  let panelUrl: string | null = null;
  while (Date.now() < deadline) {
    const match = stdout.match(/Painel:\s*(https?:\/\/\S+)/);
    if (match) {
      panelUrl = match[1];
      break;
    }
    if (exited) break;
    await delay(25);
  }
  if (panelUrl === null) {
    try {
      await stopChild(child, exit);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    throw new Error(`app não anunciou o painel. stdout=${stdout} stderr=${stderr}`);
  }
  const port = Number(new URL(panelUrl).port);
  return {
    port,
    panelUrl,
    child,
    dir,
    configPath,
    exit,
    stdout: () => stdout,
    async stop() {
      try {
        await stopChild(child, exit);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

async function withApp(
  config: Config,
  envKey: string | undefined,
  fn: (app: RunningApp) => Promise<void>,
): Promise<void> {
  const app = await spawnApp(config, envKey);
  try {
    await fn(app);
  } finally {
    await app.stop();
  }
}

function waitExit(exit: Promise<number | null>, ms: number): Promise<number | null> {
  return Promise.race([
    exit,
    delay(ms).then(() => {
      throw new Error("app não saiu a tempo");
    }),
  ]);
}

test("app real: TAVILY_API_KEY vira searchKeyFromEnv sem vazar a chave e o aviso sai uma vez sem chave", async () => {
  const fake = await startFakeLlm();
  const tavilyKey = "tvly-FAKE-SECRET-789";
  const previous = process.env.TAVILY_API_KEY;
  try {
    process.env.TAVILY_API_KEY = tavilyKey;
    const portWithKey = await getFreePort();
    await withApp(appConfig({ port: portWithKey, llmBaseUrl: fake.url }), undefined, async (app) => {
      const res = await httpCall(app.port, "GET", "/api/config");
      assert.equal(res.status, 200);
      assert.ok(!res.body.includes(tavilyKey), "GET /api/config vazou a chave da Tavily");
      const body = res.json() as { config: Config; searchKeyFromEnv: boolean };
      assert.equal(body.searchKeyFromEnv, true);
      assert.equal((body as { searchKeyStored?: boolean }).searchKeyStored, false);
      assert.deepEqual(body.config.search, { enabled: true, cooldownSeconds: 30, apiKey: "" });
      assert.equal(app.stdout().includes("TAVILY_API_KEY"), false);
    });

    delete process.env.TAVILY_API_KEY;
    const portWithoutKey = await getFreePort();
    await withApp(appConfig({ port: portWithoutKey, llmBaseUrl: fake.url }), undefined, async (app) => {
      const res = await httpCall(app.port, "GET", "/api/config");
      assert.equal(res.status, 200);
      const body = res.json() as { searchKeyFromEnv: boolean };
      assert.equal(body.searchKeyFromEnv, false);
      assert.equal((app.stdout().match(/TAVILY_API_KEY/g) ?? []).length, 1, "aviso de chave ausente sai uma vez");
    });
  } finally {
    if (previous === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previous;
    await fake.close();
  }
});

test("app real: chave da Tavily salva no config.json vira searchKeyStored sem vazar e a env vence", async () => {
  const fake = await startFakeLlm();
  const fileSearchKey = "tvly-FAKE-HOSTILE-FILE-123456";
  const envSearchKey = "tvly-FAKE-ENV-WINS-123456";
  const previous = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  try {
    const config = appConfig({ port: await getFreePort(), llmBaseUrl: fake.url });
    config.search.enabled = true;
    config.search.apiKey = fileSearchKey;
    await withApp(config, undefined, async (app) => {
      const res = await httpCall(app.port, "GET", "/api/config");
      assert.equal(res.status, 200);
      assert.ok(!res.body.includes(fileSearchKey), "GET /api/config vazou a chave da Tavily do arquivo");
      const body = res.json() as { config: Config; searchKeyFromEnv: boolean; searchKeyStored: boolean };
      assert.equal(body.searchKeyFromEnv, false);
      assert.equal(body.searchKeyStored, true);
      assert.equal(body.config.search.apiKey, "");
      const state = await httpCall(app.port, "GET", "/api/state");
      assert.equal(state.status, 200);
      assert.ok(!state.body.includes(fileSearchKey), "GET /api/state vazou a chave da Tavily");
      assert.ok(!app.stdout().includes(fileSearchKey), "logs vazaram a chave da Tavily do arquivo");
      assert.equal((app.stdout().match(/TAVILY_API_KEY/g) ?? []).length, 0, "com chave no arquivo o aviso não sai");
    });

    process.env.TAVILY_API_KEY = envSearchKey;
    const envConfig = appConfig({ port: await getFreePort(), llmBaseUrl: fake.url });
    envConfig.search.enabled = true;
    envConfig.search.apiKey = fileSearchKey;
    await withApp(envConfig, undefined, async (app) => {
      const res = await httpCall(app.port, "GET", "/api/config");
      assert.equal(res.status, 200);
      assert.ok(!res.body.includes(envSearchKey), "GET /api/config vazou a chave da Tavily do ambiente");
      assert.ok(!res.body.includes(fileSearchKey), "GET /api/config vazou a chave da Tavily do arquivo");
      const body = res.json() as { searchKeyFromEnv: boolean; searchKeyStored: boolean };
      assert.equal(body.searchKeyFromEnv, true);
      assert.equal(body.searchKeyStored, true);
      assert.ok(!app.stdout().includes(envSearchKey), "logs vazaram a chave da Tavily do ambiente");
    });
  } finally {
    if (previous === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previous;
    await fake.close();
  }
});

test("app real: GET /api/config esconde as chaves e erros do llm-test não vazam chave nem cabeçalho", async () => {
  const fake = await startFakeLlm();
  fake.setMode("error");
  const port = await getFreePort();
  const config = appConfig({ port, llmBaseUrl: fake.url, apiKey: FILE_KEY });
  try {
    await withApp(config, ENV_KEY, async (app) => {
      assert.equal(app.port, port);
      const cfg = await httpCall(app.port, "GET", "/api/config");
      assert.equal(cfg.status, 200);
      assertNoCors(cfg);
      assert.ok(!cfg.body.includes(FILE_KEY), "GET /api/config vazou a chave do arquivo");
      assert.ok(!cfg.body.includes(ENV_KEY), "GET /api/config vazou a chave do ambiente");
      const cfgBody = cfg.json() as {
        config: Config;
        hasApiKey: boolean;
        apiKeyFromEnv: boolean;
        configured: boolean;
      };
      assert.equal(cfgBody.config.llm.apiKey, "");
      assert.equal(cfgBody.hasApiKey, true);
      assert.equal(cfgBody.apiKeyFromEnv, true);
      assert.equal(cfgBody.configured, true);

      const llmRes = await postJson(app.port, "/api/llm-test", {});
      assert.equal(llmRes.status, 200);
      assertNoCors(llmRes);
      assert.ok(!llmRes.body.includes(ENV_KEY), "llm-test vazou a chave do ambiente");
      assert.ok(!llmRes.body.includes(FILE_KEY), "llm-test vazou a chave do arquivo");
      assert.ok(!/authorization/i.test(llmRes.body), "llm-test vazou cabeçalho");
      const llmBody = llmRes.json() as { ok: boolean; error?: string };
      assert.equal(llmBody.ok, false);
      assert.equal(typeof llmBody.error, "string");
      assert.ok((llmBody.error ?? "").length > 0);
      assert.equal(fake.calls.length, 1);
    });
  } finally {
    await fake.close();
  }
});

test("app real: llm-test usa prompt do sistema, texto do contrato, chave do ambiente e barra concorrência com 409", async () => {
  const fake = await startFakeLlm();
  const port = await getFreePort();
  const config = appConfig({ port, llmBaseUrl: fake.url, apiKey: FILE_KEY });
  try {
    await withApp(config, ENV_KEY, async (app) => {
      const okRes = await postJson(app.port, "/api/llm-test", {});
      assert.equal(okRes.status, 200);
      assertNoCors(okRes);
      assert.deepEqual(okRes.json(), { ok: true, text: "oi", expression: "feliz" });
      assert.equal(fake.calls.length, 1);
      const call = fake.calls[0];
      assert.equal(call.method, "POST");
      assert.ok(call.url.endsWith("/chat/completions"), `url inesperada: ${call.url}`);
      const auth = String(call.headers.authorization ?? "");
      assert.ok(auth.includes(ENV_KEY), "deveria usar a chave do ambiente");
      assert.ok(!auth.includes(FILE_KEY), "não deveria usar a chave do arquivo quando há env");
      const sent = JSON.parse(call.body) as { model: string; messages: Array<{ role: string; content: string }> };
      assert.equal(sent.model, "modelo-fake");
      const contextBlock = /\n\nContexto da live agora [^\n]*\n- Data e hora: [^\n]*/;
      const system = sent.messages[0].content;
      assert.match(system, contextBlock);
      assert.equal(system.replace(contextBlock, ""), buildSystemPrompt(config.bot, fallbackPersona(config.bot.name)));
      assert.equal(sent.messages[1].content, "Painel (teste) disse: diga oi em uma frase");

      fake.setMode("hold");
      const firstPromise = postJson(app.port, "/api/llm-test", {});
      const deadline = Date.now() + 5000;
      while (fake.calls.length < 2 && Date.now() < deadline) await delay(20);
      assert.equal(fake.calls.length, 2, "primeira chamada não chegou ao modelo falso");
      await delay(30);
      const secondRes = await postJson(app.port, "/api/llm-test", {});
      assert.equal(secondRes.status, 409);
      assertNoCors(secondRes);
      assert.deepEqual(secondRes.json(), { error: "teste em andamento" });
      assert.equal(fake.calls.length, 2, "chamada concorrente não pode chamar o modelo");
      fake.release();
      const firstRes = await firstPromise;
      assert.equal(firstRes.status, 200);
      const firstBody = firstRes.json() as { ok: boolean; text?: string; expression?: string };
      assert.equal(firstBody.ok, true);
      assert.equal(firstBody.text, "oi");
      assert.equal(firstBody.expression, "feliz");
    });
  } finally {
    await fake.close();
  }
});

test("app real: POST /api/config inválido devolve 400 em português, mantém o arquivo idêntico e continua no ar", async () => {
  const port = await getFreePort();
  const config = appConfig({ port, llmBaseUrl: "http://127.0.0.1:9/v1", apiKey: FILE_KEY });
  await withApp(config, undefined, async (app) => {
    const before = readFileSync(app.configPath);
    for (const invalid of invalidConfigs) {
      const res = await postJson(app.port, "/api/config", { config: invalid.build(validConfig()) });
      assert.equal(res.status, 400, invalid.name);
      assertNoCors(res);
      assertPortugueseFieldError(res.body, invalid.field);
      assert.ok(!res.body.includes(FILE_KEY), `resposta vazou a chave em: ${invalid.name}`);
      assert.ok(readFileSync(app.configPath).equals(before), `arquivo mudou em: ${invalid.name}`);
      assert.ok(!existsSync(join(app.dir, "config.json.tmp")), `tmp sobrou em: ${invalid.name}`);
    }
    const state = await httpCall(app.port, "GET", "/api/state");
    assert.equal(state.status, 200);
  });
});

test("app real: POST /api/config válido grava a porta nova, responde panelUrl e sai com código 75", async () => {
  const port = await getFreePort();
  let newPort = await getFreePort();
  while (newPort === port) newPort = await getFreePort();
  const newKey = "sk-test-FAKE-NEW-789";
  const config = appConfig({ port, llmBaseUrl: "http://127.0.0.1:9/v1", apiKey: FILE_KEY });
  await withApp(config, ENV_KEY, async (app) => {
    const next = validConfig();
    next.server.port = newPort;
    next.streamerbot.enabled = false;
    next.llm.baseUrl = "http://127.0.0.1:9/v1";
    next.llm.apiKey = newKey;
    const res = await postJson(app.port, "/api/config", { config: next });
    assert.equal(res.status, 200);
    assertNoCors(res);
    const { revision, ...answer } = res.json() as { revision: string };
    assert.match(revision, /^[0-9a-f]{16}$/);
    assert.deepEqual(answer, {
      restarting: true,
      panelUrl: `http://127.0.0.1:${newPort}/panel`,
    });
    assert.ok(!res.body.includes(newKey));
    assert.ok(!res.body.includes(ENV_KEY));
    assert.ok(!res.body.includes(FILE_KEY));

    const code = await waitExit(app.exit, 4000);
    assert.equal(code, 75);
    const bytes = readFileSync(app.configPath);
    assertNoBom(bytes);
    const text = bytes.toString("utf8");
    const parsed = JSON.parse(text) as Config;
    assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`);
    assert.equal(parsed.server.port, newPort);
    assert.equal(parsed.llm.profiles![0].apiKey, newKey);
    assert.ok(!text.includes(ENV_KEY));
    assert.ok(!existsSync(join(app.dir, "config.json.tmp")));
  });
});

test("app real: live-settings aplica sem reiniciar, grava no config.json sem a chave do ambiente e entra no prompt", async () => {
  const fake = await startFakeLlm();
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: fake.url, apiKey: FILE_KEY });
  try {
    await withApp(config, ENV_KEY, async (app) => {
      const res = await postJson(app.port, "/api/live-settings", { behavior: "acido", topic: "xadrez" });
      assert.equal(res.status, 200);
      const text = readFileSync(app.configPath, "utf8");
      assert.ok(text.includes('"behavior": "acido"'));
      assert.ok(text.includes(FILE_KEY), "perdeu a chave do arquivo");
      assert.ok(!text.includes(ENV_KEY), "gravou a chave do ambiente");

      assert.equal((await postJson(app.port, "/api/llm-test", {})).status, 200);
      const sent = JSON.parse(fake.calls[0].body) as { messages: Array<{ content: string }> };
      assert.ok(sent.messages[0].content.includes("Comportamento atual: ÁCIDO"));
      assert.ok(sent.messages[0].content.includes("- Jogo ou assunto: xadrez."));
      assert.equal(app.child.exitCode, null, "o app não pode reiniciar");
    });
  } finally {
    await fake.close();
  }
});

// ---- Salvar aplica sem reiniciar (decisão 0015) ----

interface FakeSocketServer {
  port: number;
  /** Conexões abertas agora e o total já aceito. */
  open(): number;
  total(): number;
  emit(source: string, type: string, data: unknown): void;
  doActions: string[];
  close(): Promise<void>;
}

// Serve de Streamer.bot (responde os pedidos) e de OBS (só conta conexões).
async function startFakeSocketServer(): Promise<FakeSocketServer> {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", handleProtocols: (protocols) => [...protocols][0] ?? false });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  let total = 0;
  const doActions: string[] = [];
  wss.on("connection", (ws) => {
    total++;
    ws.on("message", (raw) => {
      const request = JSON.parse(String(raw)) as { id: string; request?: string; action?: { name?: string } };
      if (request.request === "DoAction") doActions.push(request.action?.name ?? "");
      const info = { instanceId: "fake", name: "Streamer.bot", version: "0.2.5" };
      ws.send(JSON.stringify({ id: request.id, status: "ok", events: {}, info, actions: [] }));
    });
  });
  return {
    port: (wss.address() as { port: number }).port,
    open: () => wss.clients.size,
    total: () => total,
    doActions,
    emit(source, type, data) {
      for (const client of wss.clients) client.send(JSON.stringify({ event: { source, type }, data }));
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail(`não aconteceu: ${what}`);
    await delay(20);
  }
}

interface StateBody {
  muted: boolean;
  afk: boolean;
  configured: boolean;
  streamerbot: string;
  log: LogEntry[];
}

async function appState(port: number): Promise<StateBody> {
  return (await httpCall(port, "GET", "/api/state")).json() as StateBody;
}

async function save(app: RunningApp, config: Config, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await postJson(app.port, "/api/config", { config, ...extra });
  assert.equal(res.status, 200, res.body);
  const { revision, ...answer } = res.json() as { revision: string };
  assert.match(revision, /^[0-9a-f]{16}$/);
  assert.deepEqual(answer, { restarting: false, panelUrl: `http://127.0.0.1:${app.port}/panel` });
  return res.body;
}

function chat(sb: FakeSocketServer, user: string, text: string): void {
  sb.emit("Twitch", "ChatMessage", { text, user: { id: user, name: user } });
}

function llmRequest(call: FakeLlmCall): { model: string; user: string; auth: string | undefined } {
  const body = JSON.parse(call.body) as { model: string; messages: Array<{ content: string }> };
  return { model: body.model, user: body.messages[1].content, auth: call.headers.authorization };
}

test("app real: salvar aplica sem reiniciar e mantém mudo, AFK, registro, histórico e cooldowns", async () => {
  const fake = await startFakeLlm();
  const sb = await startFakeSocketServer();
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: fake.url, apiKey: FILE_KEY });
  Object.assign(config.streamerbot, { enabled: true, port: sb.port });
  Object.assign(config.moderation, { userCooldownSec: 30, globalCooldownSec: 0 });
  config.bot.callByName = false;
  config.tts.enabled = false;
  config.memory.enabled = false;
  config.search.enabled = false;
  try {
    await withApp(config, undefined, async (app) => {
      await until(async () => (await appState(app.port)).streamerbot === "connected", "conectar");
      chat(sb, "Ana", "!mascote primeira pergunta");
      await until(() => sb.doActions.length === 1, "primeira resposta no chat");
      const logBefore = (await appState(app.port)).log;

      const next = structuredClone(config);
      next.bot.triggers = ["!novo"];
      next.moderation.blocklist = ["banana"];
      next.llm.model = "modelo-novo";
      next.streamerbot.replyActions.twitch = "Outra Ação";
      next.voice.listenAction = "Outro Ouvir";
      await save(app, next);
      assert.equal(app.child.exitCode, null, "o app não pode reiniciar");

      chat(sb, "Ana", "!novo de novo");
      chat(sb, "Bia", "!novo uma banana");
      chat(sb, "Caio", "!mascote gatilho antigo");
      chat(sb, "Duda", "!novo segunda pergunta");
      await until(() => sb.doActions.length === 2, "segunda resposta no chat");
      assert.equal(fake.calls.length, 2);
      const sent = llmRequest(fake.calls[1]);
      assert.equal(sent.model, "modelo-novo");
      assert.match(sent.user, /primeira pergunta/, "histórico mantido");
      assert.equal(sb.doActions[1], "Outra Ação");
      const log = (await appState(app.port)).log;
      assert.deepEqual(log.slice(0, logBefore.length), logBefore, "registro mantido");
      const drops = log.filter((e) => e.kind === "drop").map((e) => `${e.user}:${e.text}`);
      assert.deepEqual(drops, ["Ana:user_cooldown", "Bia:blocked"]);
      assert.equal(sb.total(), 1, "mudar ações não reconecta");

      await postJson(app.port, "/api/mute", { muted: true });
      await postJson(app.port, "/api/afk", { afk: true });
      next.moderation.userCooldownSec = 0;
      await save(app, next);
      const state = await appState(app.port);
      assert.equal(state.muted, true);
      assert.equal(state.afk, true);
      assert.equal(sb.total(), 1);

      // O cooldown novo vale: o mesmo viewer que foi barrado agora é atendido.
      await postJson(app.port, "/api/mute", { muted: false });
      await postJson(app.port, "/api/afk", { afk: false });
      chat(sb, "Ana", "!novo agora vai");
      await until(() => sb.doActions.length === 3, "resposta com o cooldown novo");
    });
  } finally {
    await sb.close();
    await fake.close();
  }
});

test("app real: chave do ambiente segue valendo sem ir ao arquivo nem às respostas; chave removida vale na hora", async () => {
  const fake = await startFakeLlm();
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: fake.url, apiKey: FILE_KEY });
  try {
    await withApp(config, ENV_KEY, async (app) => {
      const next = structuredClone(config);
      next.llm.model = "modelo-novo";
      const body = await save(app, next);
      assert.ok(!body.includes(ENV_KEY) && !body.includes(FILE_KEY));
      await postJson(app.port, "/api/llm-test", {});
      assert.equal(llmRequest(fake.calls[0]).auth, `Bearer ${ENV_KEY}`);
      assert.ok(!readFileSync(app.configPath, "utf8").includes(ENV_KEY));
      assert.ok(!(await httpCall(app.port, "GET", "/api/config")).body.includes(ENV_KEY));
    });
    await withApp({ ...config, server: { port: await getFreePort() } }, undefined, async (app) => {
      const next = structuredClone(config);
      next.server.port = app.port;
      next.llm.apiKey = "";
      await save(app, next, { clearApiKey: true });
      await postJson(app.port, "/api/llm-test", {});
      assert.equal(llmRequest(fake.calls[1]).auth, undefined);

      // Pesquisa ligada agora: a próxima pergunta já leva a ferramenta.
      next.search = { enabled: true, cooldownSeconds: 30, apiKey: "tvly-FAKE" };
      await save(app, next);
      await postJson(app.port, "/api/test", { user: "Painel", text: "!mascote oi" });
      await until(() => fake.calls.length === 3, "pergunta com pesquisa");
      assert.match(fake.calls[2].body, /pesquisar_web/);
    });
  } finally {
    await fake.close();
  }
});

test("app real: configuração inválida ou falha de gravação não muda a memória nem o arquivo", async () => {
  const fake = await startFakeLlm();
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: fake.url });
  try {
    await withApp(config, undefined, async (app) => {
      const before = readFileSync(app.configPath);
      const next = structuredClone(config);
      next.llm.model = "modelo-novo";
      next.moderation.maxQueue = 0;
      assert.equal((await postJson(app.port, "/api/config", { config: next })).status, 400);
      next.moderation.maxQueue = 3;
      mkdirSync(`${app.configPath}.tmp`); // a gravação falha
      const failed = await postJson(app.port, "/api/config", { config: next });
      assert.equal(failed.status, 500);
      assert.deepEqual(failed.json(), { error: "Não foi possível salvar a configuração" });
      assert.ok(readFileSync(app.configPath).equals(before));
      await postJson(app.port, "/api/llm-test", {});
      assert.equal(llmRequest(fake.calls[0]).model, "modelo-fake");
    });
  } finally {
    await fake.close();
  }
});

test("app real: só mudança de conexão reconecta Streamer.bot e OBS, e dois salvamentos seguidos deixam uma conexão", async () => {
  const [first, second, last, obs, obsNext] = await Promise.all(
    Array.from({ length: 5 }, () => startFakeSocketServer()),
  );
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: "http://127.0.0.1:9/v1" });
  Object.assign(config.streamerbot, { enabled: true, port: first.port });
  Object.assign(config.obs, { enabled: true, port: obs.port });
  try {
    await withApp(config, undefined, async (app) => {
      await until(() => first.open() === 1 && obs.open() === 1, "conectar");
      const next = structuredClone(config);
      next.moderation.maxQueue = 5;
      await save(app, next);
      await delay(200);
      assert.equal(first.total(), 1);
      assert.equal(obs.total(), 1);

      next.streamerbot.port = second.port;
      next.obs.port = obsNext.port;
      const again = structuredClone(next);
      again.streamerbot.port = last.port;
      await Promise.all([postJson(app.port, "/api/config", { config: next }), save(app, again)]);
      // Os dois pedidos podem chegar em qualquer ordem: o último gravado é o que vale.
      const wanted = (JSON.parse(readFileSync(app.configPath, "utf8")) as Config).streamerbot.port;
      const winner = wanted === last.port ? last : second;
      await until(() => winner.open() === 1 && obsNext.open() === 1, "reconectar");
      await delay(1500); // mais que a primeira tentativa de reconexão
      assert.equal(first.open() + second.open() + last.open(), 1);
      assert.equal(winner.open(), 1);
      assert.equal(obs.open(), 0);

      again.streamerbot.enabled = false;
      again.obs.enabled = false;
      await save(app, again);
      await until(() => winner.open() === 0 && obsNext.open() === 0, "desconectar");
      assert.equal((await appState(app.port)).streamerbot, "disabled");
    });
  } finally {
    await Promise.all([first, second, last, obs, obsNext].map((server) => server.close()));
  }
});

test("app real: salvar a aparência avisa o overlay conectado", async () => {
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: "http://127.0.0.1:9/v1" });
  await withApp(config, undefined, async (app) => {
    const sizes: number[] = [];
    const overlay = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
    overlay.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as { type: string; appearance?: { fontSize: number } };
      if (msg.type === "appearance") sizes.push(msg.appearance?.fontSize ?? 0);
    });
    try {
      await until(() => sizes.length === 1, "aparência ao conectar");
      const next = structuredClone(config);
      next.moderation.maxQueue = 5;
      await save(app, next);
      next.appearance.fontSize = 33;
      await save(app, next);
      await until(() => sizes.length === 2, "aparência nova");
      assert.deepEqual(sizes, [config.appearance.fontSize, 33], "só avisa quando a aparência muda");
    } finally {
      overlay.terminate();
    }
  });
});

// ---- Perfis de IA (decisão 0016) ----

test("app real: ativar outro perfil vale no próximo pedido, o em andamento termina no antigo e nada se perde", async () => {
  const a = await startFakeLlm();
  const b = await startFakeLlm();
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: a.url });
  const profiles = [
    { id: "padrao", name: "A", baseUrl: a.url, model: "modelo-a", apiKey: FILE_KEY },
    { id: "b", name: "B", baseUrl: b.url, model: "modelo-b", apiKey: "sk-test-FAKE-B-789" },
  ];
  config.llm.profiles = profiles;
  try {
    await withApp(config, undefined, async (app) => {
      a.setMode("hold");
      const inFlight = postJson(app.port, "/api/llm-test", {});
      await until(() => a.calls.length === 1, "pedido no perfil A");
      const activated = await postJson(app.port, "/api/llm-profiles/activate", { id: "b" });
      assert.equal(activated.status, 200, activated.body);
      a.release();
      assert.equal(((await inFlight).json() as { ok: boolean }).ok, true);
      assert.equal(b.calls.length, 0);

      await postJson(app.port, "/api/llm-test", {});
      assert.equal(llmRequest(b.calls[0]).model, "modelo-b");
      assert.equal(llmRequest(b.calls[0]).auth, "Bearer sk-test-FAKE-B-789");
      const stored = () => (JSON.parse(readFileSync(app.configPath, "utf8")) as Config).llm;
      assert.equal(stored().activeProfile, "b");

      const shown = await httpCall(app.port, "GET", "/api/config");
      assert.ok(!shown.body.includes("sk-test-FAKE"), "GET /api/config vazou chave de perfil");
      const data = shown.json() as { config: Config; hasApiKey: boolean };
      assert.equal(data.hasApiKey, true);
      // O painel atual e o guia mandam a configuração inteira de volta.
      await save(app, data.config);
      assert.equal((await postJson(app.port, "/api/live-settings", { behavior: "acido" })).status, 200);
      assert.deepEqual(stored().profiles, profiles);
      assert.equal(stored().activeProfile, "b");
      assert.equal(app.child.exitCode, null, "o app não pode reiniciar");
    });
  } finally {
    await a.close();
    await b.close();
  }
});

test("app real: OBS que recusou a senha tenta de novo ao salvar", async () => {
  let total = 0;
  const obs = new WebSocketServer({ port: 0, host: "127.0.0.1", handleProtocols: (protocols) => [...protocols][0] ?? false });
  await new Promise<void>((resolve) => obs.once("listening", () => resolve()));
  obs.on("connection", (ws) => {
    total++;
    ws.close(4009);
  });
  const config = appConfig({ port: await getFreePort(), llmBaseUrl: "http://127.0.0.1:9/v1" });
  Object.assign(config.obs, { enabled: true, port: (obs.address() as { port: number }).port });
  const status = async (app: RunningApp) =>
    ((await httpCall(app.port, "GET", "/api/state")).json() as { obs: string }).obs;
  try {
    await withApp(config, undefined, async (app) => {
      await until(async () => (await status(app)) === "auth_failed", "senha recusada");
      assert.equal(total, 1);
      // A senha foi arrumada no OBS: os dados de conexão salvos são os mesmos.
      await save(app, config);
      await until(() => total === 2, "nova tentativa");
    });
  } finally {
    await new Promise<void>((resolve) => obs.close(() => resolve()));
  }
});
