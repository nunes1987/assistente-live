import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const logicUrl = new URL("../overlay/src/onboarding-logic.ts", import.meta.url);

async function loadLogic(): Promise<Record<string, any>> {
  const source = await readFile(logicUrl, "utf8");
  const js = stripTypeScriptTypes(source, { mode: "strip" });
  const context = vm.createContext({ URL });
  const names = ["onbAssinaturaConfig", "onbFormularioAlterado"];
  vm.runInContext(`${js}\n;globalThis.__onb = { ${names.join(", ")} };`, context, { filename: "onboarding-logic.js" });
  return (context as any).__onb;
}

function configBase(): Record<string, any> {
  return {
    server: { port: 3737 },
    streamerbot: {
      enabled: true,
      host: "127.0.0.1",
      port: 8080,
      endpoint: "/",
      replyActions: {
        twitch: "Mascote: Responder Twitch",
        youtube: "Mascote: Responder YouTube",
        kick: "Mascote: Responder Kick",
      },
    },
    llm: {
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:4b",
      apiKey: "",
      timeoutMs: 30000,
      maxTokens: 512,
      temperature: 0.7,
    },
    bot: { name: "Mascote", triggers: ["!mascote", "@mascote"], ignoreUsers: [] },
    moderation: {
      maxInputChars: 300,
      userCooldownSec: 30,
      globalCooldownSec: 5,
      maxQueue: 10,
      antiSpam: true,
      blocklist: [],
    },
    tts: { enabled: false, preset: "francisca-mascote" },
    voice: {
      enabled: false,
      listenAction: "Mascote: Ouvir",
      clipAction: "Mascote: Clipe",
      timeoutActions: { twitch: "Mascote: Timeout Twitch", youtube: "Mascote: Timeout YouTube", kick: "Mascote: Timeout Kick" },
      timeoutSeconds: 30,
      sceneAction: "Mascote: Cena",
      scenes: [],
      sourceAction: "Mascote: Fonte",
      sources: [],
      replayAction: "Mascote: Replay",
    },
    search: { enabled: true, cooldownSeconds: 30, apiKey: "" },
    alerts: { enabled: false, follows: true, minBits: 100 },
    memory: { enabled: true, notes: true },
    spontaneous: { enabled: false, intervalMinutes: 5 },
    obs: { enabled: false, host: "127.0.0.1", port: 4455, password: "" },
    appearance: {
      bubbleStyle: "pixel",
      bubbleSide: "direita",
      font: "pixelify",
      fontSize: 20,
      textColor: "#1b1f2a",
      bubbleColor: "#fffdf5",
      borderColor: "#2b3a2e",
      typingSpeed: 30,
      holdSeconds: 4,
      mascotScale: 3,
    },
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

test("painel-salvar: sem alteração fica limpo e mudar um campo fica sujo", async () => {
  const onb = await loadLogic();
  const base = configBase();
  const carregado = onb.onbAssinaturaConfig(base);
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(base)), false);

  const alterado = clone(base);
  alterado.llm.temperature = 0.8;
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(alterado)), true);

  const outro = clone(base);
  outro.search.enabled = false;
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(outro)), true);

  const comChave = clone(base);
  comChave.search.apiKey = "chave-de-teste-nao-real";
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(comChave)), true);
});

test("painel-salvar: mudar e voltar ao valor original fica limpo", async () => {
  const onb = await loadLogic();
  const base = configBase();
  const carregado = onb.onbAssinaturaConfig(base);
  const alterado = clone(base);
  alterado.bot.name = "Outro nome";
  alterado.llm.temperature = 0.9;
  alterado.search.apiKey = "chave-de-teste-nao-real";
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(alterado)), true);

  const voltou = clone(base);
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(voltou)), false);
});

test("painel-salvar: depois de salvar fica limpo", async () => {
  const onb = await loadLogic();
  const base = configBase();
  const carregado = onb.onbAssinaturaConfig(base);
  const alterado = clone(base);
  alterado.search.enabled = false;
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(alterado)), true);

  // Salvar com sucesso: o snapshot passa a ser o formulário salvo.
  const aposSalvar = onb.onbAssinaturaConfig(alterado);
  assert.equal(onb.onbFormularioAlterado(aposSalvar, onb.onbAssinaturaConfig(alterado)), false);

  // A chave sai do DOM depois de salvar; o formulário limpo continua limpo.
  const digitado = clone(base);
  digitado.search.apiKey = "chave-de-teste-nao-real";
  const salvouComChave = onb.onbAssinaturaConfig(digitado);
  const limpo = clone(digitado);
  limpo.search.apiKey = "";
  const snapshotLimpo = onb.onbAssinaturaConfig(limpo);
  assert.equal(onb.onbFormularioAlterado(salvouComChave, snapshotLimpo), true);
  assert.equal(onb.onbFormularioAlterado(snapshotLimpo, onb.onbAssinaturaConfig(limpo)), false);
});

test("painel-salvar: descartar volta aos valores carregados e fica limpo", async () => {
  const onb = await loadLogic();
  const base = configBase();
  const carregado = onb.onbAssinaturaConfig(base);
  const alterado = clone(base);
  alterado.bot.triggers = ["!outro"];
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(alterado)), true);

  // Descartar = recarregar /api/config e preencher o formulário de novo com o mesmo snapshot.
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(base)), false);
  assert.equal(onb.onbAssinaturaConfig(base), carregado);
});

test("painel-salvar: espaços em volta e números como texto não contam como alteração", async () => {
  const onb = await loadLogic();
  const base = configBase();
  const carregado = onb.onbAssinaturaConfig(base);
  const hostil = clone(base);
  hostil.bot.name = "  Mascote  ";
  hostil.llm.temperature = "0.70";
  hostil.llm.timeoutMs = " 30000 ";
  hostil.search.cooldownSeconds = "30";
  hostil.server.port = " 3737.0 ";
  hostil.bot.triggers = [" !mascote ", "@mascote "];
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(hostil)), false);

  hostil.llm.timeoutMs = "30001";
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(hostil)), true);
});

test("painel-salvar: ordem das chaves, extras e formulário ainda não carregado", async () => {
  const onb = await loadLogic();
  const base = configBase();
  const invertido: Record<string, any> = {};
  for (const chave of Object.keys(base).reverse()) invertido[chave] = base[chave];
  assert.equal(onb.onbAssinaturaConfig(base), onb.onbAssinaturaConfig(invertido));

  const carregado = onb.onbAssinaturaConfig(base, { clearSearchKey: false });
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(base, { clearSearchKey: false })), false);
  assert.equal(onb.onbFormularioAlterado(carregado, onb.onbAssinaturaConfig(base, { clearSearchKey: true })), true);

  assert.equal(onb.onbFormularioAlterado(null, onb.onbAssinaturaConfig(base)), false);
});

test("revisão nova: aba limpa recarrega, aba editada só avisa, guia aberto e limpo espera", async () => {
  const context = vm.createContext({});
  vm.runInContext(
    `${stripTypeScriptTypes(await readFile(logicUrl, "utf8"), { mode: "strip" })}\n;globalThis.__f = onbAoMudarRevisao;`,
    context,
  );
  const f = (context as any).__f;
  assert.equal(f("a", "a", false, false), "");
  assert.equal(f(undefined, "a", false, false), "", "antes de carregar não há o que comparar");
  assert.equal(f("a", undefined, false, false), "", "servidor sem revisão");
  assert.equal(f("a", "b", false, false), "recarregar");
  assert.equal(f("a", "b", false, true), "avisar");
  assert.equal(f("a", "b", true, true), "avisar");
  assert.equal(f("a", "b", true, false), "");
});

test("o painel manda a revisão carregada e acompanha revisão e IA ativa na mesma consulta", async () => {
  const ts = await readFile(new URL("../overlay/src/panel.ts", import.meta.url), "utf8");
  assert.match(ts, /revision: revisaoCarregada,/);
  assert.match(ts, /revisaoCarregada = data\.revision;/);
  const refresh = /async function refresh\(\)[\s\S]*?\n\}\n/.exec(ts)?.[0] ?? "";
  assert.match(refresh, /state\.activeProfile !== perfisIa\.active\) void carregarPerfis\(true\)/);
  assert.match(refresh, /onbAoMudarRevisao\(revisaoCarregada, state\.revision, onbAberto, formularioSujo\(\)\)/);
});

async function loadFns(...names: string[]): Promise<any> {
  const context = vm.createContext({});
  vm.runInContext(
    `${stripTypeScriptTypes(await readFile(logicUrl, "utf8"), { mode: "strip" })}\n;globalThis.__f = { ${names.join(", ")} };`,
    context,
  );
  return (context as any).__f;
}

const painelTs = await readFile(new URL("../overlay/src/panel.ts", import.meta.url), "utf8");
const trecho = (inicio: string): string => new RegExp(`${inicio}[\\s\\S]*?\\n\\}\\)?;?\\n`).exec(painelTs)?.[0] ?? "";

test("IA sem modelo ou endereço tem texto em português, conferido antes de chamar o servidor", async () => {
  const { onbFaltaNaIa } = await loadFns("onbFaltaNaIa");
  const semModelo = "Escolha um modelo: clique em Buscar modelos ou digite o nome.";
  assert.equal(onbFaltaNaIa("http://a.test/v1", " "), semModelo);
  assert.match(onbFaltaNaIa(" ", "m"), /endereço/);
  assert.equal(onbFaltaNaIa("http://a.test/v1", "m"), "");
  // Salvar geral (guia), teste do guia, salvar e testar do editor.
  for (const inicio of [
    "async function painelSalvarConfig",
    'onbLlmTestar\\.addEventListener\\("click"',
    'llmProfileTest\\.addEventListener\\("click"',
    'llmProfileForm\\.addEventListener\\("submit"',
  ]) {
    const corpo = trecho(inicio);
    const antes = corpo.indexOf("onbFaltaNaIa(");
    assert.ok(antes >= 0 && antes < corpo.search(/fetch\(|pedirPerfis/), inicio);
  }
});

test("mudar um campo testado descarta o resultado e a resposta a caminho", () => {
  assert.match(painelTs, /llmModel\.addEventListener\("input", esquecerTesteDoEditor\)/);
  assert.match(painelTs, /for \(const campo of \[apiKeyInput, clearKeyInput\]\)[\s\S]*?esquecerTesteDoEditor\(\);\s*esquecerModelosDoEditor\(\);/);
  assert.match(painelTs, /onbLlmApiKey\.addEventListener\("input", esquecerModelosDoGuia\)/);
  assert.match(trecho('llmProfileTest\\.addEventListener\\("click"'), /editorTesteGeracao\.marcar\(\)/);
  assert.match(trecho('llmProfileModels\\.addEventListener\\("click"'), /editorModelosGeracao\.marcar\(\)/);
});

test("teste final do guia reconhece a resposta pelo horário do servidor, mesmo com o registro cheio", async () => {
  const { onbRespostaNova } = await loadFns("onbRespostaNova");
  const at = (n: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, n)).toISOString();
  const cheio = Array.from({ length: 50 }, (_, i) => ({ time: at(i), kind: "out", platform: "teste", text: `${i}` }));
  const desde = at(49);
  assert.equal(onbRespostaNova(cheio, desde), undefined);
  const depois = [...cheio.slice(2), { time: at(50), kind: "in", platform: "teste", text: "oi" }];
  assert.equal(onbRespostaNova(depois, desde), undefined);
  depois.push({ time: at(51), kind: "out", platform: "teste", text: "nova" });
  assert.equal(onbRespostaNova(depois, desde)?.text, "nova");
  assert.equal(onbRespostaNova(depois.slice(-1), "")?.text, "nova", "registro vazio antes do envio");
  assert.doesNotMatch(painelTs, /onbOutAntes/);
});
