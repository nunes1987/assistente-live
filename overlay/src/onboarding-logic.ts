// Lógica pura do primeiro uso (sem DOM). Compilado como script global: nomes com prefixo onb.

type OnbStatusPasso = "ok" | "pendente" | "pulado";

interface OnbProgresso {
  done: boolean;
  steps: Record<string, "ok" | "skipped">;
}

interface OnbStreamerbotInfo {
  status: string;
  host: string;
  port: number;
  name?: string;
  version?: string;
  lastError?: string;
}

interface OnbContexto {
  configured: boolean;
  config: {
    bot: { name: string; triggers: string[] };
    streamerbot: {
      enabled: boolean;
      host: string;
      port: number;
      replyActions: { twitch: string; youtube: string; kick: string };
    };
    tts: { enabled: boolean };
    voice: { enabled: boolean };
    search: { enabled: boolean };
    alerts: { enabled: boolean };
    memory: { enabled: boolean };
    spontaneous: { enabled: boolean };
    obs: { enabled: boolean };
  } | null;
  llmTest: { ok: boolean; at?: number } | null;
  checkActions: { connected: boolean; missing: string[] } | null;
  overlayClients: number;
  streamerbotInfo: OnbStreamerbotInfo | null;
  finalTestOk: boolean;
  localProgress: OnbProgresso;
  log?: Array<{ time: string; kind: string; text?: string; hint?: string }>;
  now?: number;
}

const ONB_PASSOS = [1, 2, 3, 4, 5, 6];
const ONB_LLM_VALIDADE_MS = 10 * 60 * 1000;
// Marcas de falha da IA: prefixos crus do erro ou textos do friendlyError (src/erros.ts).
const ONB_MARCA_FALHA_IA =
  /fetch failed|ECONNREFUSED|LLM HTTP \d{3}|Não consegui falar com a IA|modelo .+ não está disponível|O modelo configurado não está disponível|chave de API foi recusada|Limite de requisições atingido|A IA demorou demais/i;

const ONB_ACOES_PADRAO = {
  twitch: "Mascote: Responder Twitch",
  youtube: "Mascote: Responder YouTube",
  kick: "Mascote: Responder Kick",
};

// Conteúdo de docs/streamerbot/acoes-streamerbot.txt embutido: script global não busca rota nova.
const ONB_ACOES_PRONTAS =
  "U0JBRR+LCAAAAAAAAv/NlW1r2zAQx7+KMBQ2iIL8bOddV/bENhhtGIzRF2fpnIjalifJSUvJd++5cbKu7Yu9KKwGG+l80t39fz7rNmjRQ7C4DTpoMVgEp85p57HzyL7qDTLOQBp0TCGz6HrjyHsWwODXxpI7jTdonTYdTcK5mAuyKHTS6t7vrUta93QT9ma51V6uZ+yLllcz9tMMy6HCt6wHC8ywR3nM2RkoYEMLDLuNBnbSonOwwhMGhsk1+Pk+LXM+dKdyH7obmmYWtLrT7dD+OKQ5WneUJOzrhntnFyx+3QZaUb5xjJkUUc7zNAx5EmYRhzBVXEIJMdS5inCU4PeAwyiYmC7+zONwkTt2UDVI+3s7IE2vZTMo/GBN+4nqNPYmWNTQuL9ffcdO6W51fDUx+gZOGo8Ldj6K2Sm0bC8mxVlZM/R7MNBs4caRHsf1Fjpl2oM8k1GaTg7WktRHk7d6tSK9SJTLWeCG6vSBSB6vyTM4AqBIvf6zHY2X5sJbhPZ9p47mweE74w/lk7GpQF4d5vfCl1EiqrJMeFqg4olKYw5ZkvEyx1REQkq6KdgW9WpNO9G3Rpne9KRISCP6bqiEz+qA/ZHgmmS6pkW7y7HipoHeofo4inVf5W420U/zSkWhBB5WNdHP85hXVSx5KOq8VGGWFkX06uiPLfS/2P8DWBBFJWqsqJnKiCdJlHGo65RnGZRCiliopHwebJwKEb4YW5mHRVIq4CqsSp5kZcGLIk95UuYZ5ZgnsghfHdvpx/g68VbWgJLgRmoTbFEIpCaOeJXXyJNIUhen8dhPeVxgkWGK+Dzs5CVYX078pgKlaVtSZpptsXJGXqG/QLs5inC0njWaQk9Wr9vJY/fgjIuSEWNvrEc1cpxOvTx4es7sj0MOTb+GeRjs7gBb4IsGawcAAA==";

const ONB_DESCARTES: Record<string, string> = {
  too_long: "Mensagem maior que o limite configurado em Moderação.",
  blocked: "Mensagem bloqueada pela lista de bloqueio.",
  user_cooldown: "Cooldown por usuário: aguarde o intervalo configurado antes de chamar de novo.",
  global_cooldown: "Cooldown global: o assistente espera alguns segundos entre respostas.",
  link: "Anti-spam: link bloqueado.",
  caps: "Anti-spam: texto com maiúsculas demais.",
  repeated: "Anti-spam: mensagem repetida.",
  flood: "Anti-spam: mensagens demais em pouco tempo.",
  muted: "O assistente está silenciado (Silenciar ligado).",
  queue_full: "Fila cheia: muitas mensagens esperando resposta.",
  output_blocked: "Resposta bloqueada pela lista de bloqueio.",
  alert_queue_full: "Fila de alertas cheia.",
  alerts_off: "Alertas desligados nas Configurações.",
  follows_off: "Reação a follows desligada nas Configurações.",
  bits_below_min: "Bits abaixo do mínimo configurado.",
  search_full: "Muitas pesquisas ao mesmo tempo; tente de novo em instantes.",
};

function onbRotuloDescarte(reason: string): string {
  return ONB_DESCARTES[reason] ?? reason;
}

function onbExtractPrompt(text: string, triggers: string[]): string | null {
  const WORD_CHAR = /[\p{L}\p{N}_]/u;
  const PUNCT_AFTER_TRIGGER = /[\s,:!?]/;
  const LEADING_PUNCT = /^\s*[,:!?]?\s*/;
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const lower = trimmed.toLowerCase();
  for (const trigger of triggers) {
    if (trigger === "") continue;
    const needle = trigger.toLowerCase();
    if (needle.startsWith("@")) {
      let index = lower.indexOf(needle);
      while (index !== -1) {
        const before = index === 0 ? "" : lower[index - 1];
        const after = lower[index + needle.length] ?? "";
        if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) {
          const rest = (trimmed.slice(0, index) + " " + trimmed.slice(index + needle.length))
            .replace(/\s+/g, " ")
            .trim();
          return rest === "" ? null : rest;
        }
        index = lower.indexOf(needle, index + 1);
      }
      continue;
    }
    if (!lower.startsWith(needle)) continue;
    const next = lower[needle.length] ?? "";
    if (next !== "" && !PUNCT_AFTER_TRIGGER.test(next)) continue;
    const rest = trimmed.slice(needle.length).replace(LEADING_PUNCT, "").trim();
    return rest === "" ? null : rest;
  }
  return null;
}

function onbTemGatilho(text: string, triggers: string[]): boolean {
  return onbExtractPrompt(text, triggers) !== null;
}

function onbSugestaoTeste(triggers: string[]): string {
  const primeiro = triggers.find((item) => item.trim() !== "") ?? "";
  return primeiro === "" ? "oi, tudo bem?" : `${primeiro} oi, tudo bem?`;
}

function onbTextoComGatilho(text: string, triggers: string[]): string {
  const primeiro = triggers.find((item) => item.trim() !== "") ?? "";
  if (primeiro === "" || onbTemGatilho(text, triggers)) return text;
  return `${primeiro} ${text}`.trim();
}

function onbAcoesEsperadas(config: OnbContexto["config"]): Array<{ platform: "twitch" | "youtube" | "kick"; name: string }> {
  if (!config) return [];
  const actions = config.streamerbot.replyActions;
  return [
    { platform: "twitch", name: actions.twitch },
    { platform: "youtube", name: actions.youtube },
    { platform: "kick", name: actions.kick },
  ];
}

function onbUsaAcoesPadrao(config: OnbContexto["config"]): boolean {
  if (!config) return false;
  const atual = config.streamerbot.replyActions;
  return (
    atual.twitch === ONB_ACOES_PADRAO.twitch &&
    atual.youtube === ONB_ACOES_PADRAO.youtube &&
    atual.kick === ONB_ACOES_PADRAO.kick
  );
}

function onbProgressoVazio(): OnbProgresso {
  return { done: false, steps: {} };
}

function onbLerProgresso(raw: string | null): OnbProgresso {
  if (!raw) return onbProgressoVazio();
  try {
    const parsed = JSON.parse(raw) as { done?: unknown; steps?: unknown };
    const out = onbProgressoVazio();
    out.done = parsed.done === true;
    if (parsed.steps && typeof parsed.steps === "object" && !Array.isArray(parsed.steps)) {
      for (const [key, value] of Object.entries(parsed.steps as Record<string, unknown>)) {
        if (value === "ok" || value === "skipped") out.steps[key] = value;
      }
    }
    return out;
  } catch {
    return onbProgressoVazio();
  }
}

function onbSalvarProgresso(progresso: OnbProgresso, passo: number, estado: "ok" | "skipped"): OnbProgresso {
  const next: OnbProgresso = { done: progresso.done, steps: { ...progresso.steps } };
  next.steps[String(passo)] = estado;
  return next;
}

function onbPodeTestarReply(confirmado: boolean): boolean {
  return confirmado === true;
}

interface OnbCaixaCopia {
  value: string;
  readOnly: boolean;
  hidden: boolean | "until-found";
  focus(): void;
  select(): void;
}

async function onbTentarCopiar(
  texto: string,
  escrever: (texto: string) => Promise<void>,
  caixa: OnbCaixaCopia,
): Promise<boolean> {
  try {
    await escrever(texto);
    caixa.hidden = true;
    return true;
  } catch {
    caixa.value = texto;
    caixa.readOnly = true;
    caixa.hidden = false;
    caixa.focus();
    caixa.select();
    return false;
  }
}

function onbAgora(ctx: OnbContexto): number {
  return typeof ctx.now === "number" ? ctx.now : Date.now();
}

function onbFalhaDeIa(entry: { text?: string; hint?: string }): boolean {
  return ONB_MARCA_FALHA_IA.test(`${entry.text ?? ""} ${entry.hint ?? ""}`);
}

function onbLlmAindaVale(ctx: OnbContexto): boolean {
  if (ctx.llmTest?.ok !== true) return false;
  const at = ctx.llmTest.at;
  if (typeof at !== "number") return true;
  const agora = onbAgora(ctx);
  if (agora - at >= ONB_LLM_VALIDADE_MS) return false;
  const erroNovo = (ctx.log ?? []).some((entry) => {
    if (entry.kind !== "error" || !onbFalhaDeIa(entry)) return false;
    const t = new Date(entry.time).getTime();
    return !Number.isNaN(t) && t >= at;
  });
  return !erroNovo;
}

function onbAvisoLlm(ctx: OnbContexto): string {
  if (ctx.llmTest?.ok !== true || onbLlmAindaVale(ctx)) return "";
  const at = ctx.llmTest.at;
  if (typeof at !== "number") return "";
  const minutos = Math.max(1, Math.floor((onbAgora(ctx) - at) / 60000));
  return `testado há ${minutos} min: clique em Conferir de novo`;
}

function onbStatusPasso(passo: number, ctx: OnbContexto): OnbStatusPasso {
  const salvo = ctx.localProgress.steps[String(passo)];
  if (salvo === "skipped") return "pulado";
  switch (passo) {
    case 1:
      if (!ctx.configured || !ctx.config) return salvo === "ok" ? "ok" : "pendente";
      return ctx.config.bot.name.trim() !== "" && ctx.config.bot.triggers.length > 0 ? "ok" : "pendente";
    case 2:
      return onbLlmAindaVale(ctx) ? "ok" : "pendente";
    case 3:
      return ctx.streamerbotInfo?.status === "connected" &&
        ctx.checkActions?.connected === true &&
        ctx.checkActions.missing.length === 0
        ? "ok"
        : "pendente";
    case 4:
      return ctx.overlayClients >= 1 ? "ok" : "pendente";
    case 5:
      if (salvo === "ok") return "ok";
      if (!ctx.config) return "pendente";
      return ctx.config.tts.enabled ||
        ctx.config.voice.enabled ||
        ctx.config.search.enabled ||
        ctx.config.alerts.enabled ||
        ctx.config.memory.enabled ||
        ctx.config.spontaneous.enabled ||
        ctx.config.obs.enabled
        ? "ok"
        : "pendente";
    case 6:
      return ctx.finalTestOk || salvo === "ok" ? "ok" : "pendente";
    default:
      return "pendente";
  }
}

function onbResumoFinal(ctx: OnbContexto): Array<{ chave: "ia" | "sb" | "acoes" | "obs"; rotulo: string; estado: OnbStatusPasso }> {
  const ia = onbStatusPasso(2, ctx);
  const sb = ctx.streamerbotInfo?.status === "connected" ? "ok" : onbStatusPasso(3, ctx) === "pulado" ? "pulado" : "pendente";
  const acoes = onbStatusPasso(3, ctx);
  const obs = onbStatusPasso(4, ctx);
  return [
    { chave: "ia", rotulo: "IA respondendo", estado: ia },
    { chave: "sb", rotulo: "Streamer.bot conectado", estado: sb },
    { chave: "acoes", rotulo: "Ações de resposta", estado: acoes },
    { chave: "obs", rotulo: "Overlay no OBS", estado: obs },
  ];
}

function onbTextoStatus(estado: OnbStatusPasso): string {
  if (estado === "ok") return "ok";
  if (estado === "pulado") return "pulado";
  return "pendente";
}

function onbTraduzirErroSb(raw: string): string {
  if (/WebSocket Error/i.test(raw)) return "erro de conexão WebSocket";
  if (/closed abnormally/i.test(raw)) return "conexão fechada pelo servidor";
  if (/ECONNREFUSED/i.test(raw)) return "conexão recusada (porta fechada?)";
  if (/timeout|timed out/i.test(raw)) return "tempo esgotado";
  return raw;
}

function onbInfoSb(info: OnbStreamerbotInfo | null): string {
  if (!info) return "Streamer.bot: sem dados";
  const endereco = `${info.host || "127.0.0.1"}:${info.port || 8080}`;
  if (info.status === "disabled") return "Streamer.bot desligado nas Configurações";
  if (info.status === "connected") {
    const nome = info.name ? ` ${info.name}` : "";
    const versao = info.version ? ` ${info.version}` : "";
    return `Conectado ao${nome}${versao} em ${endereco}`;
  }
  if (info.status === "connecting") return `Conectando em ${endereco}…`;
  const motivo = info.lastError ? ` (${onbTraduzirErroSb(info.lastError)})` : "";
  return `Sem conexão com ${endereco}${motivo}. O Streamer.bot está aberto e o WebSocket Server ligado?`;
}

function onbChipSb(info: OnbStreamerbotInfo | null): { texto: string; titulo: string } {
  if (!info) return { texto: "Streamer.bot: …", titulo: "Sem dados do Streamer.bot" };
  const endereco = `${info.host || "127.0.0.1"}:${info.port || 8080}`;
  if (info.status === "disabled") return { texto: "Streamer.bot: desligado", titulo: "Desligado nas Configurações" };
  if (info.status === "connected") return { texto: "Streamer.bot: conectado", titulo: onbInfoSb(info) };
  if (info.status === "connecting") return { texto: "Streamer.bot: conectando…", titulo: `Conectando em ${endereco}` };
  const motivo = info.lastError ? ` — ${onbTraduzirErroSb(info.lastError)}` : "";
  return { texto: "Streamer.bot: desconectado", titulo: `Sem conexão com ${endereco}${motivo}` };
}

// Forma canônica para comparar o formulário de configuração com o último estado carregado/salvo.
// Espaços em volta e números como texto não contam como alteração.
function onbCanonico(valor: unknown): unknown {
  if (typeof valor === "string") {
    const texto = valor.trim();
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(texto)) {
      const numero = Number(texto);
      if (Number.isFinite(numero)) return `#n:${numero === 0 ? 0 : numero}`;
    }
    return `#s:${texto}`;
  }
  if (typeof valor === "number") return Number.isFinite(valor) ? `#n:${valor}` : "#z:";
  if (typeof valor === "boolean") return `#b:${valor}`;
  if (valor === null) return "#z:";
  if (valor === undefined) return "#u:";
  if (Array.isArray(valor)) return valor.map(onbCanonico);
  if (typeof valor === "object") {
    const saida: Record<string, unknown> = {};
    const obj = valor as Record<string, unknown>;
    for (const chave of Object.keys(obj).sort()) {
      if (obj[chave] === undefined) continue;
      saida[chave] = onbCanonico(obj[chave]);
    }
    return saida;
  }
  return valor;
}

function onbAssinaturaConfig(config: unknown, extras: unknown = null): string {
  return JSON.stringify([onbCanonico(config), onbCanonico(extras)]);
}

function onbFormularioAlterado(carregado: string | null, atual: string): boolean {
  return carregado !== null && carregado !== atual;
}
