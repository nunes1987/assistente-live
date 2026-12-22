import assert from "node:assert/strict";
import { test } from "node:test";
import { applyConfig } from "./aplicar-config.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import type { Config } from "./config.ts";
import { createSearchSource } from "./search.ts";

test("applyConfig: muda as seções no lugar, apaga opcional ausente e diz o que mudou", () => {
  const target: Config = structuredClone(DEFAULT_CONFIG);
  target.llm.reasoningEffort = "low";
  const { llm, moderation, voice, obs, streamerbot } = target;
  const blocklist = moderation.blocklist;
  const next: Config = structuredClone(DEFAULT_CONFIG);
  next.llm.model = "outro";
  next.voice.scenes = ["Jogo"];

  const changed = applyConfig(target, next);

  assert.deepEqual([...changed].sort(), ["llm", "voice"]);
  for (const [name, section] of Object.entries({ llm, moderation, voice, obs, streamerbot })) {
    assert.equal(target[name as keyof Config], section, `${name} não pode ser trocada`);
  }
  assert.equal("reasoningEffort" in llm, false);
  assert.equal(llm.model, "outro");
  assert.deepEqual(voice.scenes, ["Jogo"]);
  assert.equal(moderation.blocklist, blocklist, "lista igual mantém a mesma referência");
  assert.equal(applyConfig(target, structuredClone(next)).size, 0);
});

test("pesquisa: liga, desliga, troca a chave e o intervalo sem esquecer a última pesquisa", async () => {
  const config = { enabled: false, apiKey: "", cooldownSeconds: 30 };
  const keys: string[] = [];
  let now = 0;
  const source = createSearchSource(config, {
    now: () => now,
    fetchImpl: (async (_url: string, init: { headers: Record<string, string> }) => {
      keys.push(init.headers.Authorization);
      return { ok: true, json: async () => ({ results: [] }) };
    }) as unknown as typeof fetch,
  });
  assert.equal(source(), undefined);
  config.enabled = true;
  assert.equal(source(), undefined, "sem chave fica desligada");
  config.apiKey = "tvly-a";
  await source()?.search("x");
  source()?.gate.mark();
  config.apiKey = "tvly-b";
  await source()?.search("x");
  assert.deepEqual(keys, ["Bearer tvly-a", "Bearer tvly-b"]);
  assert.equal(source()?.gate.msUntilFree(), 30_000);
  config.cooldownSeconds = 60;
  now = 10_000;
  assert.equal(source()?.gate.msUntilFree(), 50_000);
  config.enabled = false;
  assert.equal(source(), undefined);
});
