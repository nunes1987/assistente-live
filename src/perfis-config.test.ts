import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEnvKey, loadConfig, loadConfigOrDefault, parseConfig, saveConfig } from "./config.ts";

function withFile(content: unknown, fn: (path: string, read: () => any) => void, envKey?: string) {
  const dir = mkdtempSync(join(tmpdir(), "al-perfis-"));
  const previous = process.env.LLM_API_KEY;
  if (envKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = envKey;
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify(content), "utf8");
    fn(path, () => JSON.parse(readFileSync(path, "utf8")));
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

const A = { id: "padrao", name: "A", baseUrl: "http://a.test/v1", model: "ma", apiKey: "chave-a" };
const B = { id: "b", name: "B", baseUrl: "http://b.test/v1", model: "mb", apiKey: "chave-b", reasoningEffort: "low" };
const two = (activeProfile: string) => ({ llm: { activeProfile, profiles: [A, B] } });

test("arquivo antigo vira o perfil padrao e é migrado no próximo salvamento sem perder a chave", () => {
  const old = { baseUrl: "http://x.test/v1", model: "m", apiKey: "velha", reasoningEffort: "high" };
  for (const llm of [old, { baseUrl: "http://x.test/v1", model: "m" }]) {
    withFile({ llm }, (path, read) => {
      const config = loadConfig(path);
      const profile = { id: "padrao", name: "Minha IA", apiKey: "", ...llm };
      assert.deepEqual(config.llm.profiles, [profile]);
      assert.equal(config.llm.activeProfile, "padrao");
      assert.equal(config.llm.baseUrl, llm.baseUrl);
      assert.deepEqual(read(), { llm }, "carregar não grava");
      saveConfig(path, {}, false);
      const file = read().llm;
      assert.deepEqual(file.profiles, [profile]);
      assert.equal(file.activeProfile, "padrao");
      for (const key of ["baseUrl", "model", "apiKey", "reasoningEffort"]) assert.ok(!(key in file), key);
    });
  }
});

test("o perfil ativo dá os quatro campos; ativo inexistente cai no primeiro", () => {
  const config = parseConfig(two("b"));
  assert.deepEqual(
    [config.llm.baseUrl, config.llm.model, config.llm.apiKey, config.llm.reasoningEffort],
    [B.baseUrl, "mb", "chave-b", "low"],
  );
  const fallback = parseConfig(two("sumiu"));
  assert.equal(fallback.llm.activeProfile, "padrao");
  assert.equal(fallback.llm.model, "ma");
  assert.equal(fallback.llm.reasoningEffort, undefined);
});

test("LLM_API_KEY vale só para o perfil padrao e nunca vai para o arquivo", () => {
  withFile(two("b"), (path, read) => {
    const config = loadConfig(path);
    assert.equal(config.llm.apiKey, "chave-b");
    config.llm.activeProfile = "padrao";
    applyEnvKey(config);
    assert.equal(config.llm.apiKey, "chave-env");
    assert.equal(config.llm.profiles![0].apiKey, "chave-a", "o perfil guarda só a chave salva");
    config.llm.activeProfile = "b";
    applyEnvKey(config);
    assert.equal(config.llm.apiKey, "chave-b");
    writeFileSync(path, JSON.stringify(two("padrao")), "utf8");
    saveConfig(path, {}, false);
    assert.ok(!JSON.stringify(read()).includes("chave-env"));
    assert.equal(loadConfigOrDefault(path).config.llm.apiKey, "chave-env");
  }, "chave-env");
});

test("limites dos perfis: nome, repetido, quantidade e endereço", () => {
  const bad: Array<[unknown[], RegExp]> = [
    [[{ ...A, name: "  " }], /nome/],
    [[{ ...A, name: "x".repeat(41) }], /nome/],
    [[A, { ...B, name: " a " }], /nome/],
    [[A, { ...B, id: "padrao" }], /id/],
    [Array.from({ length: 21 }, (_, i) => ({ ...A, id: `p${i}`, name: `n${i}` })), /20/],
    [[{ ...A, baseUrl: "ftp://a.test" }], /baseUrl/],
    [[{ ...A, baseUrl: "http://u:s@a.test/v1" }], /baseUrl/],
    [[{ ...A, model: "" }], /model/],
    [[A, { ...B, baseUrl: "x" }], /baseUrl/],
  ];
  for (const [profiles, pattern] of bad) {
    assert.throws(() => parseConfig({ llm: { profiles } }), pattern, JSON.stringify(profiles).slice(0, 80));
  }
});

test("salvar a configuração ignora os perfis recebidos e aplica os campos soltos ao perfil ativo", () => {
  withFile(two("b"), (path, read) => {
    saveConfig(path, { llm: { activeProfile: "padrao", profiles: [], timeoutMs: 9000 } }, false);
    assert.deepEqual(read().llm.profiles, [A, B]);
    assert.equal(read().llm.activeProfile, "b");
    assert.equal(read().llm.timeoutMs, 9000);

    saveConfig(path, { llm: { model: "novo" } }, false);
    assert.deepEqual(read().llm.profiles, [A, { ...B, model: "novo" }]);

    // Barra no fim não é outro endereço.
    saveConfig(path, { llm: { baseUrl: `${B.baseUrl}//` } }, false);
    assert.equal(read().llm.profiles[1].apiKey, "chave-b");

    saveConfig(path, { llm: { baseUrl: "http://outro.test/v1" } }, false);
    assert.equal(read().llm.profiles[1].apiKey, "", "endereço novo sem chave nova: a antiga cai");
    saveConfig(path, { llm: { baseUrl: "http://mais.test/v1", apiKey: "nova" } }, false);
    assert.equal(read().llm.profiles[1].apiKey, "nova");
    saveConfig(path, {}, true);
    assert.equal(read().llm.profiles[1].apiKey, "");
    assert.equal(read().llm.profiles[0].apiKey, "chave-a", "clearApiKey é só do ativo");
  });
});

test("salvar a configuração com outro endereço descarta o reasoningEffort; outro modelo mantém", () => {
  withFile(two("b"), (path, read) => {
    saveConfig(path, { llm: { model: "mb2" } }, false);
    assert.equal(read().llm.profiles[1].reasoningEffort, "low");
    saveConfig(path, { llm: { baseUrl: `${B.baseUrl}/` } }, false);
    assert.equal(read().llm.profiles[1].reasoningEffort, "low");
    saveConfig(path, { llm: { baseUrl: "http://c.test/v1" } }, false);
    assert.ok(!("reasoningEffort" in read().llm.profiles[1]));
    saveConfig(path, { llm: { baseUrl: "http://d.test/v1", reasoningEffort: "high" } }, false);
    assert.equal(read().llm.profiles[1].reasoningEffort, "high");
  });
});

test("salvar a configuração apara a chave digitada; só espaços mantém a salva", () => {
  withFile(two("b"), (path, read) => {
    saveConfig(path, { llm: { apiKey: "   " } }, false);
    assert.equal(read().llm.profiles[1].apiKey, "chave-b");
    saveConfig(path, { llm: { apiKey: "  nova-chave \n" } }, false);
    assert.equal(read().llm.profiles[1].apiKey, "nova-chave");
  });
});
