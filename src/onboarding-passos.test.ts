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
    "onbRotuloProvedor",
    "onbTemGatilho",
    "onbSugestaoTeste",
    "onbTextoComGatilho",
    "onbAcoesEsperadas",
    "onbUsaAcoesPadrao",
    "onbLerProgresso",
    "onbSalvarProgresso",
    "onbPodeTestarReply",
    "onbStatusPasso",
    "onbResumoFinal",
    "onbTextoStatus",
    "onbInfoSb",
    "onbChipSb",
    "onbTraduzirErroSb",
    "onbFalhaDeIa",
    "onbAvisoLlm",
    "onbTentarCopiar",
    "onbAssinaturaConfig",
    "onbFormularioAlterado",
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
    assert.doesNotMatch(label, /cooldown|anti-spam/i, `motivo ainda contém jargão: ${reason} -> ${label}`);
  }
  assert.equal(
    onb.onbRotuloDescarte("user_cooldown"),
    "Intervalo por pessoa: aguarde o intervalo configurado antes de chamar de novo.",
  );
  assert.equal(
    onb.onbRotuloDescarte("global_cooldown"),
    "Intervalo no chat: o assistente espera alguns segundos entre respostas.",
  );
  assert.equal(onb.onbRotuloDescarte("link"), "Bloqueio de spam: link bloqueado.");
  assert.equal(onb.onbRotuloDescarte("caps"), "Bloqueio de spam: texto com maiúsculas demais.");
  assert.equal(onb.onbRotuloDescarte("repeated"), "Bloqueio de spam: mensagem repetida.");
  assert.equal(onb.onbRotuloDescarte("flood"), "Bloqueio de spam: mensagens demais em pouco tempo.");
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

test("onboarding-logic: ações prontas só são oferecidas com os nomes padrão", async () => {
  const onb = await loadLogic();
  const config = ctxBase().config;
  assert.equal(onb.onbUsaAcoesPadrao(config), true);
  assert.equal(onb.onbUsaAcoesPadrao(null), false);
  for (const [chave, valor] of [
    ["twitch", "Outra Twitch"],
    ["youtube", "Mascote: Responder Youtube"],
    ["kick", "Outra Kick"],
  ] as const) {
    const mudado = plain({
      ...config,
      streamerbot: {
        ...config.streamerbot,
        replyActions: { ...config.streamerbot.replyActions, [chave]: valor },
      },
    });
    assert.equal(onb.onbUsaAcoesPadrao(mudado), false, `nome diferente em ${chave} não pode oferecer o pacote`);
  }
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
    streamerbotInfo: { status: "connected", host: "127.0.0.1", port: 8080 },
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

test("onboarding-logic: passos 2, 3 e 4 são fatos ao vivo e voltam a pendente quando o serviço cai", async () => {
  const onb = await loadLogic();
  const conectado = ctxBase({
    llmTest: { ok: true },
    streamerbotInfo: { status: "connected", host: "127.0.0.1", port: 8080 },
    checkActions: { connected: true, missing: [] },
    overlayClients: 1,
  });
  for (const passo of [2, 3, 4]) {
    assert.equal(onb.onbStatusPasso(passo, conectado), "ok", `passo ${passo} com tudo no ar`);
  }
  assert.equal(
    onb.onbStatusPasso(3, {
      ...conectado,
      streamerbotInfo: { status: "disconnected", host: "127.0.0.1", port: 8080, lastError: "ECONNREFUSED" },
    }),
    "pendente",
    "Streamer.bot caiu depois de conectado",
  );
  assert.equal(
    onb.onbStatusPasso(3, { ...conectado, checkActions: { connected: false, missing: [] } }),
    "pendente",
    "conferência de ações sem conexão",
  );
  assert.equal(onb.onbStatusPasso(2, { ...conectado, llmTest: { ok: false } }), "pendente", "reconferência da IA falhou");
  assert.equal(onb.onbStatusPasso(4, { ...conectado, overlayClients: 0 }), "pendente", "overlay desconectou");
  const antigo = ctxBase({
    llmTest: { ok: false },
    streamerbotInfo: { status: "disconnected", host: "127.0.0.1", port: 8080 },
    localProgress: { done: false, steps: { "2": "ok", "3": "ok" } },
  });
  assert.equal(onb.onbStatusPasso(2, antigo), "pendente", "ok salvo de sessão antiga não vale com a IA fora");
  assert.equal(onb.onbStatusPasso(3, antigo), "pendente", "ok salvo de sessão antiga não vale com o Streamer.bot fora");
  assert.equal(
    onb.onbStatusPasso(3, ctxBase({
      streamerbotInfo: { status: "connected", host: "127.0.0.1", port: 8080 },
      localProgress: { done: false, steps: { "3": "ok" } },
    })),
    "pendente",
    "ok salvo de sessão antiga não vale sem conferir as ações ao vivo",
  );
});

test("onboarding-logic: ok da IA expira em 10 minutos ou quando aparece erro de IA mais novo no registro", async () => {
  const onb = await loadLogic();
  const now = Date.parse("2026-01-01T12:00:00.000Z");
  const logEntry = (msAtras: number, extra: Record<string, string>) => ({
    time: new Date(now - msAtras).toISOString(),
    kind: "error",
    platform: "teste",
    user: "Painel",
    text: "erro",
    ...extra,
  });

  const fresco = ctxBase({ llmTest: { ok: true, at: now - 60_000 }, now, log: [] });
  assert.equal(onb.onbStatusPasso(2, fresco), "ok", "ok fresco continua ok");
  assert.equal(onb.onbAvisoLlm(fresco), "");

  const comErroCru = {
    ...fresco,
    log: [logEntry(30_000, { text: "fetch failed" })],
  };
  assert.equal(onb.onbStatusPasso(2, comErroCru), "pendente", "erro de IA depois do teste volta a pendente");
  assert.equal(onb.onbAvisoLlm(comErroCru), "testado há 1 min: clique em Testar de novo");

  const comErroLlmHttp = { ...fresco, log: [logEntry(30_000, { text: "LLM HTTP 500: corpo" })] };
  assert.equal(onb.onbStatusPasso(2, comErroLlmHttp), "pendente");

  const comHintAmigavel = {
    ...fresco,
    log: [
      logEntry(30_000, {
        text: "connect ECONNREFUSED 127.0.0.1:11434",
        hint: "Não consegui falar com a IA em http://127.0.0.1:11434/v1. Se for o Ollama, abra o programa e tente de novo.",
      }),
    ],
  };
  assert.equal(onb.onbStatusPasso(2, comHintAmigavel), "pendente", "marca do friendlyError também invalida");

  const erroAnteriorAoTeste = { ...fresco, log: [logEntry(120_000, { text: "fetch failed" })] };
  assert.equal(onb.onbStatusPasso(2, erroAnteriorAoTeste), "ok", "erro anterior ao teste não invalida");

  const erroDeOutraCoisa = {
    ...fresco,
    log: [
      logEntry(30_000, {
        text: "Request failed",
        hint: "O Streamer.bot recusou a ação. O nome da ação precisa ser EXATAMENTE o que está no painel.",
      }),
    ],
  };
  assert.equal(onb.onbStatusPasso(2, erroDeOutraCoisa), "ok", "erro do Streamer.bot não é falha da IA");
  const entradaNaoErro = { ...fresco, log: [{ ...logEntry(30_000, { text: "fetch failed" }), kind: "out" }] };
  assert.equal(onb.onbStatusPasso(2, entradaNaoErro), "ok", "só entrada kind error invalida");

  const onzeMinutos = ctxBase({ llmTest: { ok: true, at: now - 11 * 60_000 }, now, log: [] });
  assert.equal(onb.onbStatusPasso(2, onzeMinutos), "pendente", "ok com 11 minutos volta a pendente");
  assert.equal(onb.onbAvisoLlm(onzeMinutos), "testado há 11 min: clique em Testar de novo");

  const pulado = ctxBase({
    llmTest: { ok: true, at: now - 20 * 60_000 },
    now,
    log: [logEntry(30_000, { text: "fetch failed" })],
    localProgress: { done: false, steps: { "2": "skipped" } },
  });
  assert.equal(onb.onbStatusPasso(2, pulado), "pulado", "pulado continua pulado");

  assert.equal(onb.onbFalhaDeIa({ text: "LLM HTTP 404" }), true);
  assert.equal(onb.onbFalhaDeIa({ text: "timeout" }), false, "timeout cru só vira falha de IA com o hint amigável");
  assert.equal(onb.onbAvisoLlm(ctxBase({ llmTest: { ok: false }, now })), "", "teste que falhou não ganha aviso de expirado");
});

test("onboarding: passo 2 no painel guarda o horário do teste e usa o registro ao vivo", async () => {
  const { ts } = await readFiles();
  assert.match(ts, /onbLlmResultado = \{ ok: data\.ok, at: Date\.now\(\) \}/);
  assert.match(ts, /log: onbUltimoEstado\?\.log \?\? \[\]/);
  assert.match(ts, /now: Date\.now\(\)/);
  assert.match(ts, /onbAvisoLlm\(onbContexto\(\)\)/);
  assert.match(ts, /onbPasso === 2/);
});

test("onboarding-logic: copiar com clipboard recusado mostra o texto numa caixa somente leitura, foca e seleciona", async () => {
  const onb = await loadLogic();
  const chamadas: string[] = [];
  const caixa = {
    value: "",
    readOnly: false,
    hidden: true,
    focus() {
      chamadas.push("focus");
    },
    select() {
      chamadas.push("select");
    },
  };
  const texto = "Copiar ações prontas: pacote inteiro";
  const recusado = await onb.onbTentarCopiar(
    texto,
    async () => {
      throw new Error("NotAllowedError");
    },
    caixa,
  );
  assert.equal(recusado, false);
  assert.equal(caixa.value, texto);
  assert.equal(caixa.readOnly, true);
  assert.equal(caixa.hidden, false);
  assert.deepEqual(chamadas, ["focus", "select"]);

  const copiado = await onb.onbTentarCopiar(
    "outro texto",
    async () => {},
    caixa,
  );
  assert.equal(copiado, true);
  assert.equal(caixa.hidden, true);
  assert.equal(caixa.value, texto, "clipboard ok não reescreve a caixa");
});

test("onboarding: todo botão de copiar usa o fallback com textarea e rótulo Copie com Ctrl+C", async () => {
  const { ts, css } = await readFiles();
  assert.match(ts, /rotulo\.textContent = "Copie com Ctrl\+C"/);
  assert.match(ts, /caixa\.readOnly = true/);
  assert.match(ts, /caixa\.setAttribute\("aria-label", "Copie com Ctrl\+C"\)/);
  assert.match(ts, /"textarea"/);
  assert.match(ts, /onbTentarCopiar\(texto, escrever, par\.caixa\)/);
  assert.match(ts, /const alvo = button\.closest\("\.actions, \.onb-url-row"\) \?\? button/);
  const copias = [...ts.matchAll(/onbCopiarComBotao\(/g)];
  assert.ok(copias.length >= 6, "esperava todos os botões de copiar usando onbCopiarComBotao");
  assert.match(ts, /onbCopiarTexto\(url, copyButton, copyStatus\)/);
  assert.match(ts, /onbCopiarComBotao\(onbCopyPack, ONB_ACOES_PRONTAS\)/);
  assert.equal(/onbSelecionarTexto/.test(ts), false, "seleção por Range antiga saiu");
  assert.match(css, /\.copy-fallback-text\s*\{[^}]*width:\s*100%/);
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
  assert.match(semConexao, /erro ao conectar com o Streamer\.bot/);
  assert.match(semConexao, /servidor local \(WebSocket Server\)/);
  assert.equal(onb.onbTraduzirErroSb("closed abnormally"), "conexão encerrada pelo Streamer.bot");
  assert.equal(onb.onbTraduzirErroSb("ECONNREFUSED"), "conexão recusada (o Streamer.bot está aberto?)");
  assert.equal(onb.onbTraduzirErroSb("request timed out"), "tempo esgotado");
  assert.equal(onb.onbChipSb({ status: "disconnected", host: "127.0.0.1", port: 8080 }).texto, "Streamer.bot: desconectado");
  assert.match(onb.onbChipSb({ status: "disconnected", host: "127.0.0.1", port: 8080 }).titulo, /127\.0\.0\.1:8080/);
});

test("onboarding-logic: onbRotuloProvedor traduz provedores e esconde credenciais/query de URLs customizadas", async () => {
  const onb = await loadLogic();
  assert.equal(onb.onbRotuloProvedor("http://127.0.0.1:11434/v1"), "Ollama (neste PC)");
  assert.equal(onb.onbRotuloProvedor("http://127.0.0.1:1234/v1"), "LM Studio (neste PC)");
  assert.equal(onb.onbRotuloProvedor("https://openrouter.ai/api/v1"), "OpenRouter");
  assert.equal(onb.onbRotuloProvedor("https://api.groq.com/openai/v1"), "Groq");
  assert.equal(onb.onbRotuloProvedor("https://api.openai.com/v1"), "OpenAI");
  assert.equal(onb.onbRotuloProvedor("https://api.exemplo.com/v1"), "api.exemplo.com");
  const hostil = onb.onbRotuloProvedor("https://user:secret@api.exemplo.com/v1?key=abc");
  assert.equal(hostil, "api.exemplo.com");
  assert.doesNotMatch(hostil, /user|secret|key|abc/);
  assert.equal(onb.onbRotuloProvedor("not-a-url"), "Serviço personalizado");
  assert.equal(onb.onbRotuloProvedor(""), "Serviço personalizado");
  assert.equal(onb.onbRotuloProvedor("mailto:a@b"), "Serviço personalizado");
  assert.equal(onb.onbRotuloProvedor("data:text/plain,abc"), "Serviço personalizado");
  assert.equal(onb.onbRotuloProvedor("http://[::1]:8080/v1"), "[::1]:8080");
  assert.equal(onb.onbRotuloProvedor("HTTPS://API.EXEMPLO.COM/v1#frag"), "api.exemplo.com");
  const localQuery = onb.onbRotuloProvedor("http://localhost:11434/v1?token=secret");
  assert.equal(localQuery, "localhost:11434");
  assert.doesNotMatch(localQuery, /token|secret/);
});

async function readFiles() {
  const [html, css, ts, logic] = await Promise.all([
    readFile(new URL("../overlay/panel.html", import.meta.url), "utf8"),
    readFile(new URL("../overlay/panel.css", import.meta.url), "utf8"),
    readFile(new URL("../overlay/src/panel.ts", import.meta.url), "utf8"),
    readFile(logicUrl, "utf8"),
  ]);
  return { html, css, ts, logic };
}

function wizardHtml(html: string): string {
  const aoVivo = html.indexOf('id="ao-vivo"');
  const start = html.indexOf('id="welcome-card"');
  const marcador = html.indexOf('id="onboarding-save-status"', start);
  const end = marcador > 0 ? html.indexOf("</section>", marcador) + "</section>".length : -1;
  assert.ok(aoVivo > 0 && start > aoVivo && end > start, "welcome-card deve ficar dentro de #ao-vivo");
  return html.slice(start, end);
}

test("onboarding: links externos do guia usam allowlist e rel seguro", async () => {
  const { html } = await readFiles();
  const wizard = wizardHtml(html);
  const links = [...wizard.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"[^>]*>/g)];
  assert.ok(links.length >= 7, `esperava pelo menos 7 links no guia, achei ${links.length}`);
  const permitidos = [
    "streamer.bot",
    "docs.streamer.bot",
    "ollama.com",
    "lmstudio.ai",
    "docs.ollama.com",
    "obsproject.com",
    "nodejs.org",
    "openrouter.ai",
    "console.groq.com",
    "github.com",
  ];
  for (const [tag, url] of links) {
    const host = new URL(url).hostname.toLowerCase();
    const permitido = permitidos.some((item) => host === item || host.endsWith(`.${item}`));
    assert.equal(permitido, true, `host fora da allowlist: ${url}`);
    assert.match(tag, /target="_blank"/, `sem target=_blank: ${url}`);
    assert.match(tag, /rel="noopener noreferrer"/, `sem rel: ${url}`);
  }
});

test("onboarding: 6 passos com secoes rotuladas, pular/voltar e botoes de copiar", async () => {
  const { html, ts } = await readFiles();
  const wizard = wizardHtml(html);
  assert.match(wizard, /role="group" aria-label="Primeiro uso"/);
  const secoes = [...wizard.matchAll(/<section id="(onb-step-\d)"[^>]*aria-labelledby="(onb-step-\d-title)"/g)];
  assert.equal(secoes.length, 6);
  for (const [, id, label] of secoes) {
    assert.ok(wizard.includes(`id="${label}"`), `título ausente do passo ${id}`);
  }
  assert.match(wizard, /id="onboarding-skip"[^>]*>Pular por enquanto</);
  assert.match(wizard, /id="onboarding-back"[^>]*>Voltar</);
  assert.match(wizard, /id="copy-overlay-url"/);
  for (const id of ["onb-copy-twitch", "onb-copy-youtube", "onb-copy-kick"]) {
    assert.ok(wizard.includes(`id="${id}"`), `botão de copiar ausente: ${id}`);
  }
  assert.match(ts, /onbCopyTwitch\.addEventListener\("click"/);
  assert.match(ts, /onbCopyYoutube\.addEventListener\("click"/);
  assert.match(ts, /onbCopyKick\.addEventListener\("click"/);
  assert.match(ts, /onboarding-skip|onboardingSkip\.addEventListener\("click"/);
});

test("onboarding: aviso do YouTube e plano B marcado como nao testado", async () => {
  const { html } = await readFiles();
  const wizard = wizardHtml(html).replace(/\s+/g, " ");
  assert.ok(
    wizard.includes(
      "Pode falhar: a documentação do Streamer.bot diz que essa sub-ação aceita só texto simples. Não foi testado. Se aparecer %message% no chat, use o plano B",
    ),
    "texto do aviso do YouTube mudou",
  );
  assert.match(wizard, /<details id="onb-plano-b"[\s\S]*?<summary>[^<]*não testado[^<]*<\/summary>/i);
  assert.ok(wizard.includes('if (!CPH.TryGetArg("message", out string message) || string.IsNullOrWhiteSpace(message)) return false;'));
  assert.ok(wizard.includes("CPH.SendYouTubeMessage(message);"));
  assert.ok(wizard.includes("public class CPHInline"));
});

test("onboarding: passo 3 oferece ações prontas e mantém o criar à mão recolhido", async () => {
  const { html, ts } = await readFiles();
  const wizard = wizardHtml(html).replace(/\s+/g, " ");
  assert.match(wizard, /id="onb-jeito-rapido"[^>]*> <h4>Jeito rápido<\/h4>/);
  assert.match(wizard, /id="onb-copy-pack"[^>]*>Copiar ações prontas</);
  assert.ok(
    wizard.includes(
      "Se você já tem ações com esses nomes, o Streamer.bot cria cópias com (Copy). Apague as antigas e renomeie as novas para o nome exato.",
    ),
    "aviso de cópia (Copy) mudou",
  );
  assert.ok(
    wizard.includes("Seus nomes de ação são diferentes dos padrões: crie à mão ou ajuste os nomes"),
    "aviso de nomes diferentes mudou",
  );
  const detalhes = wizard.indexOf('<details id="onb-criar-mao"');
  assert.ok(detalhes > 0, "detalhes Criar à mão ausente");
  assert.match(wizard.slice(detalhes, detalhes + 160), /<summary>Criar à mão<\/summary>/);
  assert.ok(wizard.indexOf('id="onb-action-youtube"') > detalhes, "tabela manual deve ficar dentro de Criar à mão");
  assert.match(ts, /onbCopyPack\.addEventListener\("click"/);
  assert.match(ts, /onbUsaAcoesPadrao\(onbConfigSalva\)/);
  assert.ok(ts.includes("Encontrei '${item.found}': renomeie para exatamente '${item.expected}'"));
});

test("onboarding: test-reply só é chamado depois do checkbox de confirmação", async () => {
  const { html, ts } = await readFiles();
  const wizard = wizardHtml(html);
  assert.match(wizard, /<input id="onb-confirm-reply" type="checkbox"/);
  assert.match(wizard, /Entendi que isso escreve no meu chat ao vivo/);
  const chamadas = [...ts.matchAll(/\/api\/streamerbot\/test-reply/g)];
  assert.equal(chamadas.length, 1, "esperava uma única chamada a test-reply");
  const volta = ts.slice(Math.max(0, chamadas[0].index! - 900), chamadas[0].index! + 300);
  assert.match(volta, /onbPodeTestarReply\(onbConfirmReply\.checked\)/);
  assert.match(volta, /confirm: true/);
});

test("onboarding: sem innerHTML e sem nome fixo de assistente no cabeçalho do guia", async () => {
  const { html, ts, logic } = await readFiles();
  assert.equal(/innerHTML/.test(ts), false, "panel.ts não pode usar innerHTML");
  assert.equal(/innerHTML/.test(logic), false, "onboarding-logic.ts não pode usar innerHTML");
  const wizard = wizardHtml(html);
  const cabecalho = wizard.slice(0, wizard.indexOf('id="onboarding-progress"'));
  assert.match(cabecalho, /Vamos dar vida ao seu assistente/);
  assert.equal(/mascote|Mascote/i.test(cabecalho), false, "cabeçalho não pode citar um assistente específico");
  assert.match(html, /<script src="\/dist\/onboarding-logic\.js"><\/script>\s*<script type="module" src="\/dist\/panel\.js">/);
  assert.equal(/\bexport\b/.test(logic), false, "onboarding-logic.ts é script global, sem export");
});

test("onboarding: Pixelify Sans nunca acima de 500 em panel.css", async () => {
  const { css } = await readFiles();
  const blocos = css.split("}");
  let regrasComPixelify = 0;
  for (const bloco of blocos) {
    if (!/Pixelify/i.test(bloco)) continue;
    regrasComPixelify++;
    for (const m of bloco.matchAll(/font-weight\s*:\s*(\d+)/g)) {
      assert.ok(Number(m[1]) <= 500, `font-weight ${m[1]} com Pixelify em: ${bloco.slice(0, 80)}`);
    }
    for (const m of bloco.matchAll(/(?:^|[{;\s])font\s*:\s*(\d+)\s/g)) {
      assert.ok(Number(m[1]) <= 500, `font: ${m[1]} com Pixelify em: ${bloco.slice(0, 80)}`);
    }
  }
  assert.ok(regrasComPixelify >= 5, "esperava regras com Pixelify em panel.css");
});
