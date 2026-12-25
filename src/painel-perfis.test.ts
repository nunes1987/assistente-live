import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const read = (path: string): Promise<string> => readFile(new URL(path, import.meta.url), "utf8");
const html = await read("../overlay/panel.html");
const ts = await read("../overlay/src/panel.ts");

const context = vm.createContext({});
vm.runInContext(
  `${stripTypeScriptTypes(await read("../overlay/src/onboarding-logic.ts"), { mode: "strip" })}
;globalThis.__onb = { ONB_PRESETS, onbLlmParaSalvar, onbProvedorDoEndereco, onbEnderecoLocal, onbAvisosChave, onbGeracao };`,
  context,
);
const onb = (context as any).__onb;
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const carregado = { baseUrl: "https://a.example/v1", model: "m1" };

test("perfis: endereço, modelo e chave só vão no salvar geral quando a pessoa mudou o guia", () => {
  const enviar = (mudou: Record<string, string>) =>
    plain(onb.onbLlmParaSalvar(carregado, { ...carregado, apiKey: "", ...mudou }));
  assert.deepEqual(enviar({}), {});
  assert.deepEqual(enviar({ baseUrl: " https://a.example/v1 " }), {});
  assert.deepEqual(enviar({ model: "m2" }), { model: "m2" }, "só o modelo não sobrescreve o endereço");
  const novo = { baseUrl: "https://b.example/v1", model: "m1", apiKey: "" };
  assert.deepEqual(enviar({ baseUrl: novo.baseUrl }), novo);
  // A chave digitada vai junto com o endereço que a pessoa está vendo.
  assert.deepEqual(enviar({ apiKey: "chave-falsa" }), { ...carregado, apiKey: "chave-falsa" });
});

test("perfis: provedor preenche o endereço e o endereço aponta o provedor", () => {
  for (const [nome, preset] of Object.entries(onb.ONB_PRESETS as Record<string, { baseUrl: string }>)) {
    assert.equal(onb.onbProvedorDoEndereco(`${preset.baseUrl}/`), nome);
  }
  assert.equal(onb.ONB_PRESETS.lmstudio.baseUrl, "http://127.0.0.1:1234/v1");
  assert.equal(onb.ONB_PRESETS.lmstudio.model, undefined);
  assert.equal(onb.onbProvedorDoEndereco("https://outro.example/v1"), "custom");
});

test("perfis: endereço local não precisa de chave", () => {
  for (const url of ["http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://[::1]:8000/v1"]) {
    assert.equal(onb.onbEnderecoLocal(url), true, url);
  }
  for (const url of ["https://api.openai.com/v1", "http://127.0.0.1.example.com/v1", "texto"]) {
    assert.equal(onb.onbEnderecoLocal(url), false, url);
  }
});

test("perfis: avisos da chave quando o endereço muda", () => {
  const perfil = { baseUrl: "https://a.example/v1", hasKey: true, keyFromEnv: false };
  assert.deepEqual(plain(onb.onbAvisosChave(perfil, "https://a.example/v1/")), []);
  assert.deepEqual(plain(onb.onbAvisosChave(perfil, "https://b.example/v1")), [
    "Mudou o endereço: digite a chave de novo; a chave salva só vale para o endereço antigo.",
  ]);
  const env = { ...perfil, hasKey: false, keyFromEnv: true };
  const igual = plain(onb.onbAvisosChave(env, perfil.baseUrl)) as string[];
  assert.deepEqual(igual, ["A chave deste perfil está configurada no sistema (LLM_API_KEY)."]);
  const mudou = plain(onb.onbAvisosChave(env, "https://b.example/v1")) as string[];
  assert.ok(mudou.includes("Atenção: ao salvar, essa chave do sistema passará a ser usada no novo endereço."));
  assert.deepEqual(plain(onb.onbAvisosChave(undefined, "https://b.example/v1")), []);
});

test("perfis: resposta que chega depois de trocar de editor é ignorada", () => {
  const geracao = onb.onbGeracao();
  const doPerfilA = geracao.marcar();
  assert.equal(doPerfilA(), true);
  geracao.avancar();
  assert.equal(doPerfilA(), false);
  assert.equal(geracao.marcar()(), true);
  assert.match(ts, /const atual = editorGeracao\.marcar\(\);[\s\S]*?if \(!atual\(\)\) return;/);
});

test("perfis: o editor tem formulário próprio, fora do salvar geral", () => {
  const geral = /<form id="config-form"[\s\S]*?<\/form>/.exec(html)?.[0] ?? "";
  assert.ok(html.includes('<form id="llm-profile-form"'));
  assert.doesNotMatch(geral, /<form id="llm-profile-form"/);
  for (const id of [
    "llm-profile-name",
    "llm-preset",
    "llm-base-url",
    "llm-model",
    "llm-api-key",
    "llm-clear-key",
  ]) {
    const tag = new RegExp(`<(input|select)\\s[^>]*id="${id}"[^>]*>`).exec(geral)?.[0] ?? "";
    assert.match(tag, /form="llm-profile-form"/, `${id}: Enter salva o perfil, nunca a configuração`);
  }
  assert.match(geral, /<button type="submit" id="llm-profile-save" form="llm-profile-form">Salvar perfil<\/button>/);
  for (const [id, rotulo] of [
    ["llm-profile-new", "Novo perfil"],
    ["llm-profile-models", "Buscar modelos"],
    ["llm-profile-test", "Testar"],
    ["llm-profile-cancel", "Cancelar"],
  ]) {
    assert.match(geral, new RegExp(`<button type="button" id="${id}"[^>]*>${rotulo}</button>`));
  }
  assert.match(geral, /<datalist id="llm-model-list">/);
  const build = /function buildConfig\(\)[\s\S]*?\n\}\n/.exec(ts)?.[0] ?? "";
  assert.doesNotMatch(build, /\b(llmBaseUrl|llmModel|apiKeyInput|clearKeyInput)\b/);
  assert.match(build, /onbLlmParaSalvar\(llmCarregado,/);
  assert.doesNotMatch(ts, /clearApiKey/);
});

test("perfis: o guia tem LM Studio e Buscar modelos", () => {
  const passo = /<section id="onb-step-2"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  assert.match(passo, /<option value="lmstudio">LM Studio local<\/option>/);
  assert.match(passo, /<button type="button" id="onb-llm-models"[^>]*>Buscar modelos<\/button>/);
  assert.match(passo, /<datalist id="onb-llm-model-list">/);
});

test("perfis: o cartão Jeito dele agora troca a IA ativa", () => {
  const cartao = /<section[^>]*aria-labelledby="titulo-jeito"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  assert.match(cartao, /<div id="live-ai" hidden>/);
  assert.match(cartao, /<span>IA ativa<\/span>\s*<select id="live-ai-select">/);
  assert.match(cartao, /<p id="live-ai-status" class="status" role="status">/);
  assert.match(ts, /liveAiBox\.hidden = !perfisIa \|\| !configuredFlag \|\| perfisIa\.profiles\.length < 2;/);
  assert.match(ts, /option\.textContent = perfil\.name;/);
  // Depois de ativar (ou falhar), a lista volta a mostrar o perfil que está valendo.
  assert.match(ts, /await ativarPerfil\(liveAiSelect\.value, liveAiStatus\);\s*renderIaAtiva\(\);/);
  assert.match(ts, /detalhe\.textContent = `\$\{perfil\.model\} · \$\{onbRotuloProvedor\(perfil\.baseUrl\)\}`;/);
});

test("perfis: mostrarIaAtiva esconde #live-ai com menos de 2 perfis ou sem configuração", () => {
  const fnMatch = /function mostrarIaAtiva\(\): void \{[\s\S]*?\n\}/.exec(ts);
  assert.ok(fnMatch, "mostrarIaAtiva ausente");
  const liveAiBox = { hidden: false };
  const ctx = vm.createContext({
    liveAiBox,
    perfisIa: null as { profiles: unknown[] } | null,
    configuredFlag: true,
  });
  vm.runInContext(
    `${stripTypeScriptTypes(fnMatch[0], { mode: "strip" })}\nglobalThis.run = mostrarIaAtiva;`,
    ctx,
  );
  const run = (ctx as any).run as () => void;

  run();
  assert.equal(liveAiBox.hidden, true, "null");

  ctx.perfisIa = { profiles: [] };
  run();
  assert.equal(liveAiBox.hidden, true, "0 perfis");

  ctx.perfisIa = { profiles: [{ id: "a" }] };
  run();
  assert.equal(liveAiBox.hidden, true, "1 perfil");

  ctx.perfisIa = { profiles: [{ id: "a" }, { id: "b" }] };
  ctx.configuredFlag = false;
  run();
  assert.equal(liveAiBox.hidden, true, "2 perfis antes da configuração");

  ctx.configuredFlag = true;
  run();
  assert.equal(liveAiBox.hidden, false, "2 perfis configurado");
});

test("perfis: passo 2 avisa quando o endereço muda e esvaziaria a chave salva", () => {
  const passo2 = /<section id="onb-step-2"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  assert.match(
    passo2,
    /<label class="field" for="onb-llm-api-key">[\s\S]*?<\/label>\s*<p id="onb-llm-key-note" class="onb-warning" role="status" hidden><\/p>/,
    "#onb-llm-key-note deve ficar logo abaixo do campo da chave no passo 2",
  );
  assert.match(ts, /const onbLlmKeyNote = byId<HTMLParagraphElement>\("onb-llm-key-note"\);/);

  const fnMatch = /function renderAvisosChaveDoGuia\(\): void \{[\s\S]*?\n\}/.exec(ts);
  assert.ok(fnMatch, "renderAvisosChaveDoGuia ausente");
  assert.doesNotMatch(fnMatch[0], /innerHTML/);

  const onbLlmKeyNote = { textContent: "anterior", hidden: false };
  const onbLlmBaseUrl = { value: "https://a.example/v1" };
  const ctx = vm.createContext({
    perfisIa: null as { active: string; profiles: Array<{ id: string; baseUrl: string; hasKey: boolean; keyFromEnv: boolean }> } | null,
    onbLlmKeyNote,
    onbLlmBaseUrl,
    onbAvisosChave: onb.onbAvisosChave,
  });
  vm.runInContext(
    `${stripTypeScriptTypes(fnMatch[0], { mode: "strip" })}\nglobalThis.run = renderAvisosChaveDoGuia;`,
    ctx,
  );
  const run = (ctx as any).run as () => void;

  // Antes de carregar perfis (ou servidor sem perfis): esconde sem erro.
  run();
  assert.equal(onbLlmKeyNote.textContent, "");
  assert.equal(onbLlmKeyNote.hidden, true);

  ctx.perfisIa = {
    active: "p1",
    profiles: [{ id: "p1", baseUrl: "https://a.example/v1", hasKey: true, keyFromEnv: false }],
  };
  run();
  assert.equal(onbLlmKeyNote.textContent, "");
  assert.equal(onbLlmKeyNote.hidden, true);

  onbLlmBaseUrl.value = "https://b.example/v1";
  run();
  assert.equal(
    onbLlmKeyNote.textContent,
    "Mudou o endereço: digite a chave de novo; a chave salva só vale para o endereço antigo.",
  );
  assert.equal(onbLlmKeyNote.hidden, false);

  ctx.perfisIa = {
    active: "p2",
    profiles: [{ id: "p2", baseUrl: "https://a.example/v1", hasKey: false, keyFromEnv: true }],
  };
  onbLlmBaseUrl.value = "https://a.example/v1";
  run();
  assert.equal(onbLlmKeyNote.textContent, "A chave deste perfil está configurada no sistema (LLM_API_KEY).");
  assert.equal(onbLlmKeyNote.hidden, false);

  // Garantir ligação em todos os pontos de mudança do passo 2.
  const fn = (nome: string): string => new RegExp(`function ${nome}\\([\\s\\S]*?\\n\\}\\n`).exec(ts)?.[0] ?? "";
  assert.match(fn("aplicarPerfis"), /renderAvisosChaveDoGuia\(\);/);
  assert.match(fn("preencherIaDoGuia"), /renderAvisosChaveDoGuia\(\);/);
  assert.match(fn("escolherProvedorDoGuia"), /renderAvisosChaveDoGuia\(\);/);
  assert.match(
    ts,
    /onbLlmBaseUrl\.addEventListener\("input", \(\) => \{[\s\S]*?renderAvisosChaveDoGuia\(\);[\s\S]*?\}\);/,
  );
});
