import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path: string): Promise<string> => readFile(new URL(path, import.meta.url), "utf8");
const html = await read("../overlay/panel.html");
const ts = await read("../overlay/src/panel.ts");

const aoVivo = html.slice(html.indexOf('id="ao-vivo"'), html.indexOf('id="personalidade"'));
const cartao = /<section[^>]*aria-labelledby="titulo-jeito"[^>]*>[\s\S]*?<\/section>/.exec(aoVivo)?.[0] ?? "";

test("o cartão Jeito dele agora fica em Ao vivo", () => {
  assert.match(cartao, /<h2 id="titulo-jeito">Jeito dele agora<\/h2>/);
  assert.match(cartao, /<p id="live-state" class="status" role="status">/);
  assert.match(cartao, /<p id="live-game" class="hint" hidden>/);
});

test("o cartão tem os controles rotulados", () => {
  assert.match(cartao, /<select id="live-behavior">/);
  for (const [valor, rotulo] of [["normal", "Normal"], ["acido", "Ácido"], ["carinhoso", "Carinhoso"]]) {
    assert.ok(cartao.includes(`<option value="${valor}">${rotulo}</option>`), valor);
  }
  for (const [id, rotulo] of [
    ["live-reply-chat", "Responder também no chat"],
    ["live-call-by-name", "Atender quando chamado pelo nome"],
  ]) {
    assert.match(cartao, new RegExp(`<input id="${id}" type="checkbox" />\\s*<span>${rotulo}</span>`));
  }
  assert.match(cartao, /<span>Jogo ou assunto da live<\/span>\s*<input id="live-topic" type="text" maxlength="100"/);
  assert.match(cartao, /<button type="button" id="live-topic-save"[^>]*>Salvar assunto<\/button>/);
  assert.match(cartao, /<button type="button" id="live-topic-clear"[^>]*>Limpar<\/button>/);
});

test("panel.ts fala com /api/live-settings e mostra texto do servidor só como texto", () => {
  assert.ok(ts.includes('fetch("/api/live-settings"'));
  assert.match(ts, /setStatus\(liveStatus, `Não foi possível alterar: \$\{/);
  assert.match(ts, /function setStatus\([^)]*\)[^{]*\{\s*el\.textContent = text;/);
  assert.doesNotMatch(ts, /live\w*\.(innerHTML|outerHTML|insertAdjacentHTML)/);
});

test("o cartão nasce escondido e some quando /api/state não traz live", () => {
  assert.match(cartao, /<section[^>]* hidden[ >]/);
  assert.ok(ts.includes("liveCard.hidden = !live;"));
  assert.ok(ts.includes("renderLive(state.live);"));
});

test("o cartão traz explicações curtas ao lado das opções", () => {
  assert.ok(cartao.includes("Troca qual IA responde agora, sem precisar abrir Configurações."));
  assert.ok(cartao.includes("Desligado, a resposta aparece só no overlay e na voz."));
  assert.ok(cartao.includes("Responde quando alguém citar o nome do assistente no chat, mesmo sem comando."));
});
