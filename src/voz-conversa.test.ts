import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "./config.ts";
import { createChatters } from "./chatters.ts";
import { createHistory } from "./historico.ts";
import type { LlmMessage } from "./llm.ts";
import { createTools, FALLBACK_REACTIONS } from "./tools.ts";
import type { ToolDeps } from "./tools.ts";
import { buildVoiceUserMessage, createVoice, fallbackResultLine } from "./voice.ts";

function makeTools(overrides: Partial<ToolDeps> = {}) {
  return createTools({
    voice: DEFAULT_CONFIG.voice,
    doAction: async () => ({}),
    postTwitchChat: async () => {},
    chatters: createChatters({ botName: "Mascote", ignoreUsers: [] }),
    liveStart: { get: () => null, set: () => {}, clear: () => {} },
    appendNote: () => {},
    log: () => {},
    ...overrides,
  });
}

const names = (tools: ReturnType<typeof createTools>) => tools.definitions.map((tool) => tool.function.name);

test("mudar_comportamento só aparece com setBehavior e valida o enum", async () => {
  assert.ok(!names(makeTools()).includes("mudar_comportamento"));
  assert.deepEqual(await makeTools().execute("mudar_comportamento", { comportamento: "acido" }), {
    ok: false,
    motivo: "ferramenta_desconhecida",
  });

  const set: string[] = [];
  const tools = makeTools({ setBehavior: (behavior) => void set.push(behavior) });
  assert.ok(names(tools).includes("mudar_comportamento"));
  for (const comportamento of ["bravo", undefined, 1]) {
    assert.deepEqual(await tools.execute("mudar_comportamento", { comportamento }), {
      ok: false,
      motivo: "argumento_invalido",
    });
  }
  assert.deepEqual(await tools.execute("mudar_comportamento", { comportamento: "acido" }), {
    ok: true,
    comportamento: "acido",
  });
  assert.deepEqual(set, ["acido"]);

  const failing = makeTools({
    setBehavior: () => {
      throw new Error("disco cheio");
    },
  });
  assert.deepEqual(await failing.execute("mudar_comportamento", { comportamento: "normal" }), {
    ok: false,
    motivo: "falha",
  });
});

test("falas de reserva do mudar_comportamento", () => {
  assert.equal(FALLBACK_REACTIONS.mudar_comportamento, "[feliz] Deixa comigo!");
  assert.equal(
    fallbackResultLine("mudar_comportamento", { ok: true, comportamento: "acido" }),
    "[feliz] Pronto, agora tô no modo ácido!",
  );
  assert.equal(
    fallbackResultLine("mudar_comportamento", { ok: true, comportamento: "carinhoso" }),
    "[feliz] Pronto, agora tô no modo carinhoso!",
  );
  assert.equal(fallbackResultLine("mudar_comportamento", { ok: false }), "[neutro] Não consegui mudar meu jeito agora.");
});

test("voz: o histórico vem antes da transcrição, que é guardada como Streamer (voz)", async () => {
  const history = createHistory();
  history.add("Ana (twitch)", "joga de novo");
  const calls: LlmMessage[][] = [];
  const voice = createVoice({
    llm: {
      ask: async () => null,
      chat: async (messages) => {
        calls.push(messages);
        return { content: "[feliz] Bora!", toolCalls: [] };
      },
    },
    tools: makeTools(),
    getPersona: () => "Persona",
    speak: async () => {},
    record: () => {},
    history,
  });
  await voice.start("o que pediram?");
  const content = String(calls[0][1].content);
  assert.ok(content.startsWith("Conversa recente na live"));
  assert.ok(content.includes("Ana (twitch): joga de novo\n\nMensagem do streamer (transcrição): o que pediram?"));
  assert.ok(!content.includes("Streamer (voz)"));
  assert.ok(history.block().endsWith("Streamer (voz): o que pediram?"));
  assert.equal(buildVoiceUserMessage("oi", []), "Mensagem do streamer (transcrição): oi");
});
