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
;globalThis.__onb = { onbPortao, onbCamposDoProvedor, onbSeguirNome, onbHumor };`,
  context,
);
const onb = (context as any).__onb;
const plain = (value: unknown): any => JSON.parse(JSON.stringify(value));

const passo2 = /<section id="onb-step-2"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
const funcao = (nome: string): string => new RegExp(`function ${nome}\\([\\s\\S]*?\\n\\}\\n`).exec(ts)?.[0] ?? "";

test("guia: Avançar salva só quando algo mudou e não sai do passo se o salvar falhar", async () => {
  const passos: string[] = [];
  const portao = onb.onbPortao();
  const salvar = (ok: boolean) => async () => (passos.push("salvar"), ok);
  const seguir = () => passos.push("seguir");

  await portao(1, false, salvar(true), seguir);
  assert.deepEqual(passos.splice(0), ["seguir"]);
  await portao(1, true, salvar(true), seguir);
  assert.deepEqual(passos.splice(0), ["salvar", "seguir"]);
  await portao(1, true, salvar(false), seguir);
  assert.deepEqual(passos.splice(0), ["salvar"]);

  assert.match(ts, /onboardingNext\.addEventListener\("click", \(event\) => \{[\s\S]*?guiaPortao\(event\.detail, formularioSujo\(\)/);
  assert.match(ts, /onboardingFinish\.addEventListener\("click", \(event\) => \{[\s\S]*?guiaPortao\(event\.detail, formularioSujo\(\)/);
  assert.doesNotMatch(html + ts, /onboarding-save"|onboardingSave\b/);
  assert.doesNotMatch(html + ts, /[Cc]lique em "?Salvar"? (antes|para aplicar)/);
});

test("guia: duplo clique não salva duas vezes nem pula um passo", async () => {
  const passos: string[] = [];
  const portao = onb.onbPortao();
  let liberar = (_ok: boolean) => {};
  const salvar = () => (passos.push("salvar"), new Promise<boolean>((resolve) => (liberar = resolve)));
  const primeiro = portao(1, true, salvar, () => passos.push("seguir"));
  await portao(1, true, salvar, () => passos.push("seguir de novo"));
  liberar(true);
  await primeiro;
  // Segundo clique de um duplo clique, sem nada a salvar.
  await portao(2, false, salvar, () => passos.push("pulou"));
  assert.deepEqual(passos, ["salvar", "seguir"]);
  // O portão volta a aceitar depois que o salvar termina.
  await portao(0, false, salvar, () => passos.push("teclado"));
  assert.equal(passos.at(-1), "teclado");
});

test("guia: salvar nunca volta de passo", () => {
  const salvar = funcao("painelSalvarConfig");
  assert.ok(salvar.includes("/api/config"));
  assert.doesNotMatch(salvar, /onbIrPara|onbFechar|onbAbrir/);
});

test("barra de alterações não salvas também aparece em Ao vivo, fora do guia", () => {
  assert.match(ts, /const SECOES_COM_CONFIG: PainelSecaoId\[\] = \["ao-vivo", "personalidade", "memoria", "configuracoes"\];/);
  assert.match(ts, /const visivel = !onbAberto && SECOES_COM_CONFIG\.includes\(painelSecaoAtual\) && formularioSujo\(\);/);
  // Em Ao vivo o status das Configurações está escondido: o motivo da falha sai na própria barra.
  assert.match(ts, /unsavedMessage\.textContent = ok \?[^;]*configStatus\.textContent/);
});

test("guia: o passo 2 testa a IA que está na tela", () => {
  assert.match(passo2, /<button type="button" id="onb-llm-test"[^>]*>Testar<\/button>/);
  assert.doesNotMatch(passo2, /Conferir|já salva|salve/i);
  assert.match(ts, /pedirPerfis<LlmTestResponse>\("\/test", \{ id: perfisIa\?\.active, \.\.\.iaDoGuia\(\) \}\)/);
  assert.doesNotMatch(ts, /onbCheckLocal|onbCheckCloud/);
});

test("guia: passo 2 tem dois cartões que preenchem um bloco só de campos", () => {
  const cartoes = passo2.slice(0, passo2.indexOf('for="onb-llm-preset"'));
  assert.match(cartoes, /<h4>No meu computador<\/h4>[\s\S]*<h4>Na nuvem<\/h4>/);
  for (const [valor, rotulo] of [["ollama", "Ollama"], ["lmstudio", "LM Studio"], ["openrouter", "OpenRouter"], ["groq", "Groq"]]) {
    assert.match(cartoes, new RegExp(`<button type="button"[^>]*data-onb-usar="${valor}"[^>]*>Usar ${rotulo}</button>`));
  }
  assert.match(cartoes, /ollama pull qwen3:4b/);
  assert.match(cartoes, /openrouter\.ai\/keys[\s\S]*console\.groq\.com\/keys/);
  assert.doesNotMatch(cartoes, /<(input|select)/);
});

test("provedor: trocar põe o modelo sugerido ou esvazia o campo", () => {
  const url = "http://meu.example/v1";
  assert.deepEqual(plain(onb.onbCamposDoProvedor("ollama", url)), { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:4b" });
  assert.deepEqual(plain(onb.onbCamposDoProvedor("openrouter", url)), { baseUrl: "https://openrouter.ai/api/v1", model: "" });
  assert.deepEqual(plain(onb.onbCamposDoProvedor("custom", url)), { baseUrl: url, model: "" });
  assert.match(funcao("aplicarProvedor"), /onbCamposDoProvedor\(/);
});

test("guia: os gatilhos seguem o nome enquanto ninguém mexeu neles", () => {
  const padrao = ["!mascote", "@mascote"];
  const seguir = (base: string, nome: string, gatilhos: string[]) => plain(onb.onbSeguirNome(base, nome, gatilhos));
  assert.deepEqual(seguir("Mascote", "Pipoca", padrao), { nome: "Pipoca", gatilhos: ["!pipoca", "@pipoca"] });
  assert.deepEqual(seguir("Mascote", "Zé Ção-2!", padrao).gatilhos, ["!zecao2", "@zecao2"]);
  assert.deepEqual(seguir("Mascote", "Pipoca", ["!oi"]).gatilhos, ["!oi"], "editados não mudam");
  // Campo apagado ou só com símbolos: ficam os anteriores, e o próximo nome ainda os acompanha.
  assert.deepEqual(seguir("Mascote", " !! ", padrao), { nome: "Mascote", gatilhos: padrao });
  assert.match(ts, /onbSeguirNome\(/);
});

test("humor: guia aberto é primeiro uso; só a conexão caída diz qual é o problema", () => {
  const base = { guiaAberto: false, erroRecente: false, sbCaiu: false, pensando: false, configurado: true };
  const humor = (mudou: Record<string, boolean>) => plain(onb.onbHumor({ ...base, ...mudou }));
  assert.deepEqual(humor({ guiaAberto: true, sbCaiu: true, erroRecente: true }), {
    expr: "neutro",
    texto: "primeiro uso · configure o assistente",
  });
  assert.deepEqual(humor({ sbCaiu: true }), { expr: "bravo", texto: "Streamer.bot desconectado" });
  assert.deepEqual(humor({ sbCaiu: true, erroRecente: true }), { expr: "bravo", texto: "com problema · confira o registro" });
  assert.equal(humor({ pensando: true }).expr, "pensando");
  assert.equal(humor({}).expr, "feliz");
  assert.equal(humor({ configurado: false }).expr, "neutro");
});

test("textos do AFK dizem que ele responde sem ser chamado", () => {
  assert.doesNotMatch(html, /segura as respostas/i);
  assert.equal([...html.matchAll(/<strong>Modo AFK:<\/strong>[^<]*sem ser chamado/g)].length, 2);
  assert.match(html, /<strong>descartado:<\/strong>[^<]*fila cheia/);
});

test("guia: ligar memória no passo 5 também liga memory.notes, sem acoplar a aba Memória", () => {
  const match = /onbMemoryEnabled\.addEventListener\("change",[\s\S]*?\n\}\);/.exec(ts);
  assert.ok(match, "listener de onbMemoryEnabled ausente");
  const handlers: Array<() => void> = [];
  let atualizarCalls = 0;
  const onbMemoryEnabled = {
    checked: false,
    addEventListener: (event: string, fn: () => void) => {
      if (event === "change") handlers.push(fn);
    },
  };
  const memoryNotes = { checked: false };
  const ctx = vm.createContext({
    onbMemoryEnabled,
    memoryNotes,
    atualizarBarraSalvar: () => {
      atualizarCalls++;
    },
  });
  vm.runInContext(stripTypeScriptTypes(match[0], { mode: "strip" }), ctx);
  assert.equal(handlers.length, 1);

  onbMemoryEnabled.checked = true;
  handlers[0]();
  assert.equal(memoryNotes.checked, true);
  assert.equal(atualizarCalls, 1);

  // Desmarcar no guia não força memoryNotes para false.
  onbMemoryEnabled.checked = false;
  handlers[0]();
  assert.equal(memoryNotes.checked, true);

  // O par da aba Memória não acopla memoryEnabled a memoryNotes.
  const ligarCaixa = funcao("onbLigarCaixa");
  assert.doesNotMatch(ligarCaixa, /memoryNotes/);
});

test("guia: passo 3 descreve o pacote de 8 ações e passo 5 explica o OBS direto", () => {
  const passo3 = (/<section id="onb-step-3"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "").replace(/\s+/g, " ");
  const rapido = (/<div id="onb-jeito-rapido"[\s\S]*?<\/div>\s*<p id="onb-pack-indisponivel"/.exec(passo3)?.[0] ?? "");
  assert.match(rapido, /<h4>Jeito rápido<\/h4>/);
  assert.match(rapido, /8 ações/);
  assert.match(rapido, /3 ações de resposta|3 de resposta/);
  assert.match(rapido, /Mascote: Ouvir/);
  assert.match(rapido, /F9/);
  assert.doesNotMatch(rapido, /As 3 ações são criadas/);
  assert.doesNotMatch(passo3, /<h4>As 3 ações de resposta<\/h4>/);

  const passo5 = (/<section id="onb-step-5"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "").replace(/\s+/g, " ");
  assert.match(
    passo5,
    /<label class="toggle" for="onb-obs-enabled">[\s\S]*?Conectar ao OBS[\s\S]*?saúde da live[\s\S]*?cenas[\s\S]*?fontes[\s\S]*?replay[\s\S]*?<\/label>\s*<p class="hint">[\s\S]*?<\/p>/,
  );
  assert.doesNotMatch(passo5, /Saúde da live via OBS|OBS WebSocket/);
  assert.match(passo5, /Ferramentas → Configurações do servidor WebSocket/);
  assert.match(passo5, /Configurações → OBS/);
  assert.match(passo5, /Configurações → Comandos de voz/);
  assert.match(passo5, /Buscar cenas e fontes do OBS/);
  // Nenhuma entrada de senha ou seletor foi adicionada ao passo 5.
  assert.doesNotMatch(passo5, /onb-obs-password|obs-resources/i);
});
