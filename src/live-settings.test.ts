import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, loadConfig, saveConfig } from "./config.ts";
import { createLiveContext, createLiveSettings } from "./contexto.ts";
import type { LivePatch } from "./contexto.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, ServerPipeline } from "./server.ts";

const DEFAULT_LIVE = { behavior: "normal", replyInChat: true, callByName: true, topic: "", game: "" };

const pipeline: ServerPipeline = {
  handle: () => {},
  setMuted: () => {},
  setAfk: () => {},
  state: () => ({ muted: false, afk: false, log: [] }),
};

function setup(persist: () => void = () => {}, configured = true) {
  const config = structuredClone(DEFAULT_CONFIG);
  const context = createLiveContext();
  const persisted: unknown[] = [];
  const settings = createLiveSettings({
    config,
    context,
    configured: () => configured,
    persist: (fields) => {
      persist();
      persisted.push(fields);
    },
  });
  return { config, context, persisted, settings };
}

async function withServer(
  admin: Partial<ServerAdmin> | undefined,
  run: (base: string, post: (body: string, headers?: Record<string, string>) => Promise<Response>) => Promise<void>,
) {
  const server = await startServer({ port: 0, pipeline, admin: admin as ServerAdmin | undefined });
  const base = `http://127.0.0.1:${server.port}`;
  const post = (body: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/live-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    });
  try {
    await run(base, post);
  } finally {
    await server.close();
  }
}

function adminFor(ctx: ReturnType<typeof setup>): Partial<ServerAdmin> {
  return {
    configured: () => true,
    streamerbotStatus: () => "disabled",
    liveSettings: () => ctx.settings.state(),
    applyLiveSettings: (patch: LivePatch) => ctx.settings.apply(patch),
  };
}

test("POST /api/live-settings aplica, persiste só o que mudou e aparece em /api/state", async () => {
  const ctx = setup();
  await withServer(adminFor(ctx), async (base, post) => {
    const res = await post(JSON.stringify({ behavior: "acido", replyInChat: false, extra: 1 }));
    assert.equal(res.status, 200);
    const expected = { ...DEFAULT_LIVE, behavior: "acido", replyInChat: false };
    assert.deepEqual(await res.json(), expected);
    assert.equal(ctx.config.bot.behavior, "acido");
    assert.deepEqual(ctx.persisted, [{ behavior: "acido", replyInChat: false, callByName: true }]);

    const topic = await post(JSON.stringify({ topic: "  speedrun\nde Celeste " }));
    assert.deepEqual(await topic.json(), { ...expected, topic: "speedrun de Celeste" });
    assert.equal(ctx.persisted.length, 1);

    const state = (await (await fetch(`${base}/api/state`)).json()) as { live: unknown };
    assert.deepEqual(state.live, { ...expected, topic: "speedrun de Celeste" });
  });
});

test("POST /api/live-settings recusa corpo inválido com 400 citando o campo", async () => {
  const ctx = setup();
  await withServer(adminFor(ctx), async (_base, post) => {
    const cases: Array<[string, string]> = [
      ["{", "JSON inválido"],
      ["{}", "behavior"],
      ['{"outro":1}', "behavior"],
      ['{"behavior":"bravo"}', "Campo behavior deve ser normal, acido ou carinhoso"],
      ['{"replyInChat":"sim"}', "replyInChat"],
      ['{"callByName":null}', "callByName"],
      ['{"topic":1}', "topic"],
      [JSON.stringify({ behavior: "acido", topic: "a".repeat(101) }), "topic"],
    ];
    for (const [body, message] of cases) {
      const res = await post(body);
      assert.equal(res.status, 400, body);
      assert.ok((await res.text()).includes(message), body);
    }
    assert.deepEqual(ctx.settings.state(), DEFAULT_LIVE);
    assert.equal(ctx.persisted.length, 0);
  });
});

test("falha ao salvar: 500 e nada muda", async () => {
  const ctx = setup(() => {
    throw new Error("EACCES");
  });
  await withServer(adminFor(ctx), async (_base, post) => {
    const res = await post(JSON.stringify({ callByName: false, topic: "xadrez" }));
    assert.equal(res.status, 500);
    assert.equal(await res.text(), "Não foi possível salvar a configuração");
    assert.deepEqual(ctx.settings.state(), DEFAULT_LIVE);
    assert.equal(ctx.config.bot.callByName, true);
  });
});

test("sem configuração salva: aplica só em memória e não grava o config.json", () => {
  const ctx = setup(() => assert.fail("não deveria gravar"), false);
  const state = ctx.settings.apply({ behavior: "acido", replyInChat: false, topic: "xadrez" });
  assert.deepEqual(state, { ...DEFAULT_LIVE, behavior: "acido", replyInChat: false, topic: "xadrez" });
  assert.equal(ctx.config.bot.behavior, "acido");
  assert.equal(ctx.config.bot.replyInChat, false);
  assert.equal(ctx.persisted.length, 0);
});

test("a rota tem a mesma guarda de origem e não existe sem admin; /api/state traz o padrão", async () => {
  const ctx = setup();
  await withServer(adminFor(ctx), async (_base, post) => {
    const res = await post('{"behavior":"acido"}', { Origin: "http://evil.example" });
    assert.equal(res.status, 403);
    assert.equal(ctx.config.bot.behavior, "normal");
  });
  await withServer(undefined, async (base, post) => {
    assert.equal((await post('{"behavior":"acido"}')).status, 404);
    const state = (await (await fetch(`${base}/api/state`)).json()) as { live: unknown };
    assert.deepEqual(state.live, DEFAULT_LIVE);
  });
});

test("persistir a partir de uma cópia sem chaves mantém a chave do arquivo e não grava a da memória", () => {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-"));
  const path = join(dir, "config.json");
  try {
    writeFileSync(path, JSON.stringify({ llm: { apiKey: "chave-do-arquivo" } }), "utf8");
    const config = loadConfig(path);
    config.llm.apiKey = "chave-do-ambiente";
    const settings = createLiveSettings({
      config,
      context: createLiveContext(),
      configured: () => true,
      persist: (fields) => {
        const copy = structuredClone(config);
        copy.llm.apiKey = "";
        Object.assign(copy.bot, fields);
        saveConfig(path, copy, false);
      },
    });
    settings.apply({ behavior: "carinhoso" });
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes("chave-do-arquivo"));
    assert.ok(!text.includes("chave-do-ambiente"));
    assert.ok(text.includes('"behavior": "carinhoso"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
