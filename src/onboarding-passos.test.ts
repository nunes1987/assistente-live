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
  const names = [
    "onbRotuloDescarte",
    "onbTemGatilho",
    "onbSugestaoTeste",
    "onbTextoComGatilho",
    "onbAcoesEsperadas",
    "onbLerProgresso",
    "onbSalvarProgresso",
    "onbPodeTestarReply",
    "onbStatusPasso",
    "onbResumoFinal",
    "onbTextoStatus",
    "onbInfoSb",
    "onbChipSb",
    "onbHostPermitido",
  ];
  vm.runInContext(`${js}\n;globalThis.__onb = { ${names.join(", ")} };`, context, { filename: "onboarding-logic.js" });
  return (context as any).__onb;
}

function plain(value: unknown): any {
  return JSON.parse(JSON.stringify(value));
}

function ctxBase(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    configured: true,
    config: {
      bot: { name: "Mascote", triggers: ["!mascote"] },
      streamerbot: {
        enabled: true,
        host: "127.0.0.1",
        port: 8080,
        replyActions: {
          twitch: "Mascote: Responder Twitch",
          youtube: "Mascote: Responder YouTube",
          kick: "Mascote: Responder Kick",
        },
      },
      tts: { enabled: false },
      voice: { enabled: false },
      search: { enabled: false },
      alerts: { enabled: false },
      memory: { enabled: false },
      spontaneous: { enabled: false },
      obs: { enabled: false },
    },
    llmTest: null,
    checkActions: null,
    overlayClients: 0,
    streamerbotInfo: null,
    finalTestOk: false,
    localProgress: { done: false, steps: {} },
    ...overrides,
  };
}

test("onboarding-logic: traduz os motivos de descarte do pipeline", async () => {
  const onb = await loadLogic();
  for (const reason of [
    "too_long",
    "blocked",
    "user_cooldown",
    "global_cooldown",
    "link",
    "caps",
    "repeated",
    "flood",
    "muted",
    "queue_full",
    "output_blocked",
    "alert_queue_full",
    "alerts_off",
    "follows_off",
    "bits_below_min",
    "search_full",
  ]) {
    const label = onb.onbRotuloDescarte(reason);
    assert.notEqual(label, reason, `motivo sem tradução: ${reason}`);
    assert.ok(label.length > 6);
  }
  assert.equal(onb.onbRotuloDescarte("outro_motivo"), "outro_motivo");
});

test("onboarding-logic: gatilho do teste e aviso de mensagem sem gatilho", async () => {
  const onb = await loadLogic();
  const triggers = ["!mascote", "@mascote"];
  assert.equal(onb.onbTemGatilho("!mascote oi, tudo bem?", triggers), true);
  assert.equal(onb.onbTemGatilho("oi, tudo bem?", triggers), false);
  assert.equal(onb.onbTemGatilho("!mascote", triggers), false, "só o gatilho não gera prompt");
  assert.equal(onb.onbTemGatilho("Oi @mascote tudo bem", triggers), true);
  assert.equal(onb.onbSugestaoTeste(triggers), "!mascote oi, tudo bem?");
  assert.equal(onb.onbSugestaoTeste([]), "oi, tudo bem?");
  assert.equal(onb.onbTextoComGatilho("oi, tudo bem?", triggers), "!mascote oi, tudo bem?");
  assert.equal(onb.onbTextoComGatilho("!mascote oi", triggers), "!mascote oi");
});

test("onboarding-logic: ações esperadas vêm da config", async () => {
  const onb = await loadLogic();
  const acoes = plain(onb.onbAcoesEsperadas(ctxBase().config));
  assert.deepEqual(
    acoes.map((a: any) => a.platform),
    ["twitch", "youtube", "kick"],
  );
  assert.equal(acoes[1].name, "Mascote: Responder YouTube");
  assert.deepEqual(plain(onb.onbAcoesEsperadas(null)), []);
});

test("onboarding-logic: progresso local tolera lixo e salva ok/pulado", async () => {
  const onb = await loadLogic();
  assert.deepEqual(plain(onb.onbLerProgresso(null)), { done: false, steps: {} });
  assert.deepEqual(plain(onb.onbLerProgresso("{oops")), { done: false, steps: {} });
  assert.deepEqual(plain(onb.onbLerProgresso('{"done":true,"steps":{"2":"ok","3":"skipped","4":"outro"}}')), {
    done: true,
    steps: { "2": "ok", "3": "skipped" },
  });
  const saved = plain(onb.onbSalvarProgresso({ done: false, steps: { "1": "ok" } }, 3, "skipped"));
  assert.deepEqual(saved, { done: false, steps: { "1": "ok", "3": "skipped" } });
});

test("onboarding-logic: passos só ficam ok com verificação real e pulo não bloqueia", async () => {
  const onb = await loadLogic();
  const vazio = ctxBase({ configured: false, config: null });
  for (const passo of [1, 2, 3, 4, 5, 6]) {
    assert.equal(onb.onbStatusPasso(passo, vazio), "pendente", `passo ${passo} sem verificação`);
  }
  const ok = ctxBase({
    llmTest: { ok: true },
    checkActions: { connected: true, missing: [] },
    overlayClients: 1,
    finalTestOk: true,
  });
  for (const passo of [1, 2, 3, 4, 5, 6]) {
    assert.equal(onb.onbStatusPasso(passo, ok), passo === 5 ? "pendente" : "ok", `passo ${passo} verificado`);
  }
  const pulado = ctxBase({ localProgress: { done: false, steps: { "5": "skipped", "6": "skipped" } } });
  assert.equal(onb.onbStatusPasso(5, pulado), "pulado");
  assert.equal(onb.onbStatusPasso(6, pulado), "pulado");
  assert.equal(
    onb.onbStatusPasso(3, ctxBase({ checkActions: { connected: true, missing: ["Mascote: Responder YouTube"] } })),
    "pendente",
    "ação faltando não pode marcar ok",
  );
  assert.equal(onb.onbStatusPasso(2, ctxBase({ llmTest: { ok: false } })), "pendente");
});

test("onboarding-logic: resumo final e estado textual sem depender só de cor", async () => {
  const onb = await loadLogic();
  const resumo = plain(onb.onbResumoFinal(
    ctxBase({
      llmTest: { ok: true },
      streamerbotInfo: { status: "connected", host: "127.0.0.1", port: 8080, name: "Streamer.bot", version: "0.2.5" },
      checkActions: { connected: true, missing: [] },
      overlayClients: 1,
      localProgress: { done: false, steps: { "4": "skipped" } },
    })),
  );
  const porChave = Object.fromEntries(resumo.map((item: any) => [item.chave, item.estado]));
  assert.deepEqual(porChave, { ia: "ok", sb: "ok", acoes: "ok", obs: "pulado" });
  assert.equal(onb.onbTextoStatus("ok"), "ok");
  assert.equal(onb.onbTextoStatus("pendente"), "pendente");
  assert.equal(onb.onbTextoStatus("pulado"), "pulado");
});

test("onboarding-logic: test-reply só é permitido com o checkbox confirmado", async () => {
  const onb = await loadLogic();
  assert.equal(onb.onbPodeTestarReply(false), false);
  assert.equal(onb.onbPodeTestarReply(true), true);
});

test("onboarding-logic: Streamer.bot distingue desligado, sem conexão e conectado", async () => {
  const onb = await loadLogic();
  const desligado = onb.onbInfoSb({ status: "disabled", host: "127.0.0.1", port: 8080 });
  const conectado = onb.onbInfoSb({
    status: "connected",
    host: "127.0.0.1",
    port: 8080,
    name: "Streamer.bot",
    version: "0.2.5",
  });
  const semConexao = onb.onbInfoSb({ status: "disconnected", host: "127.0.0.1", port: 8080, lastError: "WebSocket Error" });
  assert.match(desligado, /desligado/);
  assert.match(conectado, /Conectado.*Streamer\.bot.*0\.2\.5.*127\.0\.0\.1:8080/);
  assert.match(semConexao, /Sem conexão com 127\.0\.0\.1:8080/);
  assert.match(semConexao, /WebSocket Error/);
  assert.equal(onb.onbChipSb({ status: "disconnected", host: "127.0.0.1", port: 8080 }).texto, "Streamer.bot: desconectado");
  assert.match(onb.onbChipSb({ status: "disconnected", host: "127.0.0.1", port: 8080 }).titulo, /127\.0\.0\.1:8080/);
});

test("onboarding-logic: allowlist de hosts dos links externos", async () => {
  const onb = await loadLogic();
  for (const url of [
    "https://streamer.bot/downloads",
    "https://docs.streamer.bot/guide/platforms/twitch",
    "https://ollama.com/download/windows",
    "https://docs.ollama.com/cli",
    "https://obsproject.com/kb/browser-source",
    "https://nodejs.org/en/download",
    "https://openrouter.ai/keys",
    "https://console.groq.com/keys",
    "https://github.com/streamerbot",
  ]) {
    assert.equal(onb.onbHostPermitido(url), true, url);
  }
  for (const url of ["https://example.com/x", "http://streamer.bot.evil.com/", "not a url", "javascript:alert(1)"]) {
    assert.equal(onb.onbHostPermitido(url), false, url);
  }
});
