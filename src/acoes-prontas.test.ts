import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { DEFAULT_CONFIG } from "./config.ts";

const PACK_PATH = new URL("../docs/streamerbot/acoes-streamerbot.txt", import.meta.url);

interface AcaoPacote {
  name?: unknown;
  triggers?: unknown;
  subActions?: Array<{ text?: unknown }>;
}

interface Pacote {
  meta?: { author?: unknown; name?: unknown; description?: unknown; [key: string]: unknown };
  data?: { actions?: AcaoPacote[]; [key: string]: unknown };
  [key: string]: unknown;
}

const PROIBIDOS: Array<[string, RegExp]> = [
  ["caminho de usuário do Windows", /(?:[A-Za-z]:[\\/]|\\\\)Users[\\/]/i],
  ["e-mail", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/],
  [
    "token",
    /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{8,}|\bBearer\s+\S+|"(?:api[_-]?key|token|secret|password|authorization)"\s*:\s*"\S+"/i,
  ],
];

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) strings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      strings(item, out);
    }
  }
  return out;
}

function truncar(texto: string): string {
  return texto.length > 60 ? `${texto.slice(0, 57)}...` : texto;
}

function decodePack(text: string): Pacote {
  const linha = text.replace(/\r?\n$/, "");
  assert.ok(linha.length > 0, "pacote vazio");
  assert.equal(/\s/.test(linha), false, "pacote deve ser uma linha só, sem espaços");
  assert.match(linha, /^[A-Za-z0-9+/]+={0,2}$/, "pacote deve ser base64");
  const bytes = Buffer.from(linha, "base64");
  assert.equal(bytes.subarray(0, 4).toString("latin1"), "SBAE", "cabeçalho do pacote deve ser SBAE");
  return JSON.parse(gunzipSync(bytes.subarray(4)).toString("utf8")) as Pacote;
}

function encodePack(pack: unknown): string {
  return Buffer.concat([
    Buffer.from("SBAE", "latin1"),
    gzipSync(Buffer.from(JSON.stringify(pack), "utf8")),
  ]).toString("base64");
}

function expectedActionNames(): string[] {
  const { replyActions } = DEFAULT_CONFIG.streamerbot;
  const { listenAction, clipAction, timeoutActions } = DEFAULT_CONFIG.voice;
  return [
    ...Object.values(replyActions),
    listenAction,
    clipAction,
    ...Object.values(timeoutActions),
  ];
}

function validarPacote(text: string): void {
  const pack = decodePack(text);
  assert.equal(pack.meta?.author, "", "meta.author deve ficar vazio (sem dado pessoal)");
  assert.equal(typeof pack.meta?.name, "string");
  const data = pack.data;
  assert.ok(data && typeof data === "object", "data ausente");
  const actions = data.actions;
  assert.ok(Array.isArray(actions), "data.actions ausente");
  const esperados = expectedActionNames();
  assert.equal(actions.length, esperados.length, `pacote deve ter exatamente ${esperados.length} ações`);
  assert.deepEqual(
    actions.map((action) => String(action.name)).sort(),
    [...esperados].sort(),
    "nomes das ações devem ser iguais aos nomes padrão do config",
  );
  const replyNames = new Set(Object.values(DEFAULT_CONFIG.streamerbot.replyActions));
  const listenName = DEFAULT_CONFIG.voice.listenAction;
  for (const action of actions) {
    const name = String(action.name);
    assert.ok(name !== "", "ação sem nome");
    const subs = action.subActions;
    assert.ok(Array.isArray(subs), `ação ${name} sem lista de sub-ações`);
    if (name === listenName) {
      assert.ok(Array.isArray(action.triggers) && action.triggers.length === 1, `ação ${name} deve ter 1 trigger`);
      assert.equal(subs.length, 0, `ação ${name} não deve ter sub-ações`);
    } else {
      assert.deepEqual(action.triggers, [], `ação ${name} não pode ter trigger`);
      assert.ok(subs.length > 0, `ação ${name} sem sub-ação`);
      if (replyNames.has(name)) {
        for (const sub of subs) {
          assert.equal(sub.text, "%message%", `sub-ação de ${name} deve usar %message%`);
        }
      }
    }
  }
  for (const [key, value] of Object.entries(data)) {
    if (key === "actions") continue;
    assert.ok(Array.isArray(value) && value.length === 0, `data.${key} deveria estar vazio`);
  }
  for (const texto of strings(pack)) {
    for (const [nome, regex] of PROIBIDOS) {
      assert.doesNotMatch(texto, regex, `pacote contém ${nome}: ${truncar(texto)}`);
    }
  }
  assert.equal(typeof pack.meta?.description, "string", "meta.description deve ser texto");
  const description = pack.meta.description as string;
  assert.match(description, /\b8\b/, "meta.description deve mencionar 8 ações");
  assert.doesNotMatch(description, /\b11\b|\bOBS\b/i, "meta.description não deve citar 11 ou OBS");
}

test("ações prontas: pacote do repositório decodifica e tem as 8 ações padrão", () => {
  const text = readFileSync(PACK_PATH, "utf8");
  validarPacote(text);
  const pack = decodePack(text);
  assert.equal(pack.meta?.author, "");
  const nomes = (pack.data?.actions ?? []).map((action) => action.name as string);
  assert.deepEqual([...nomes].sort(), expectedActionNames().sort());
});

test("ações prontas: texto embutido no guia é idêntico ao arquivo docs", () => {
  const docs = readFileSync(PACK_PATH, "utf8").trim();
  const logic = readFileSync(new URL("../overlay/src/onboarding-logic.ts", import.meta.url), "utf8");
  const embutido = /const ONB_ACOES_PRONTAS =\s*"([A-Za-z0-9+/=]+)";/.exec(logic)?.[1];
  assert.ok(embutido, "onboarding-logic.ts deve embutir ONB_ACOES_PRONTAS em base64");
  assert.equal(embutido, docs, "ONB_ACOES_PRONTAS deve ser igual a docs/streamerbot/acoes-streamerbot.txt");
});

test("ações prontas: teste hostil rejeita autor, trigger indevido, comando, nome errado, sub-ação errada e dado sensível", () => {
  const hostil = (mudar: (pack: Record<string, any>) => void): string => {
    const pack = JSON.parse(JSON.stringify(decodePack(readFileSync(PACK_PATH, "utf8")))) as Record<string, any>;
    mudar(pack);
    return encodePack(pack);
  };

  assert.throws(
    () => validarPacote(hostil((p) => (p.meta.author = "Fulano de Tal"))),
    /author/,
    "export com autor preenchido deve falhar",
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.meta.author = "Fulano <fulano@example.com>"))),
    /author|e-mail/,
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.meta.description = "11 acoes do grupo Mascote"))),
    /8 ações/,
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.meta.description = "8 acoes com OBS"))),
    /OBS/i,
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.meta.description = "C:\\Users\\fulano\\export.txt"))),
    /caminho/,
  );
  assert.throws(() => validarPacote(hostil((p) => (p.meta.description = "contato fulano@example.com"))), /e-mail/);
  assert.throws(
    () => validarPacote(hostil((p) => (p.meta.description = "sk-1234567890abcdefghij"))),
    /token/,
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.data.actions[0].triggers = [{ type: "chat" }]))),
    /trigger/,
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.data.actions[0].subActions[0].text = "oi"))),
    /%message%/,
  );
  assert.throws(
    () => validarPacote(hostil((p) => (p.data.actions[0].name = "Mascote: Responder Youtube"))),
    /nomes/,
  );
  assert.throws(() => validarPacote(hostil((p) => p.data.commands.push({ name: "!oi" }))), /data\.commands/);
  assert.throws(() => validarPacote(hostil((p) => p.data.timers.push({ name: "timer" }))), /data\.timers/);
  assert.throws(() => validarPacote(hostil((p) => p.data.actions.push(p.data.actions[0]))), /8 ações/);
});
