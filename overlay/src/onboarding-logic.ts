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
const ONB_PRESETS: Record<string, { baseUrl: string; model?: string }> = {
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:4b" },
  lmstudio: { baseUrl: "http://127.0.0.1:1234/v1" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1" },
  groq: { baseUrl: "https://api.groq.com/openai/v1" },
  openai: { baseUrl: "https://api.openai.com/v1" },
};
const ONB_MOODS = {
  primeiroUso: "primeiro uso · configure o assistente",
  feliz: "feliz · pronto para a live",
  pensando: "pensando · respondendo…",
  erro: "com problema · confira o registro",
  semStreamerbot: "Streamer.bot desconectado",
};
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
  "U0JBRR+LCAAAAAAAAArNmFtr3EYUx7+KGDAkoGPmprnsmxOatjRtimMKpfjhzMyZtfCutNXFjmv83Yv25sbZEEOdxHpYpDNidub/OzfNLVvSgGx2yxpcEpuxk76v+4GagYq39RUVUGBsqS9SW/yKfWwHYiXDcbhoOzZjrGRX1PV127AZE8fimLOSJepjV6+GrVXczzDvxtV+nmKFHRZt8fAfX3TUr9p+wL4sYrvEJrV9kai4av8pi6FeUjsOBRXvXr1/eVycrKjBfjflrHg3XtVdMdCyGLp6PqeuePHGvzzerLk9HZuTuFlXMy4WJVvWTb0cl3/s9jBZ70qWcKMJrl/u2eyvW1YnNmNKkYlcWrCVEKCFkYCiShDRo8JskyRkJft7pHESk28vOPCzu1jJqMGwoMRmQzdSyehDXIyJ3nTt8qe6H9ruhs0yLvqPh36nJtXNfD+05bdX4nRSsUnUFWfX9RAvWMnmXTuu7t+ZRFlc401/Ojb7abpJ7+VOpa0xtk0cu46aYW/ayjtpc16yfgwn/9FqoA8Dm7GjJfU9zumIlWxV30+3qpuz9v3QES5/aNLePPb0qh12KmRcLALGy93zWn8vNQ/ea6gcJdCpUoBGG/CWKi55jJJHVrJrqucXA5vxkg03K2IzwUu2wmkDP6cd+weq102iD2zG786n/S4WuOop/Tgptt7jXbl1gcqGJEVEECEL0NYqCEFFEDxbn4SpnJPPzgV+qePld3aAR9BF7gLPFEALL0FraQBzrsAY9DxyxZP2h+iqinPxZICjFU77hJBE8KCNd+CcrUB7a5A7q6MTzw7wn+14NgZ61oxD12KK2G/QrbXmjpP3WkKwmUDLqAArNcWWVY6coYroEHH9lMDRCFmJzCE51KC5JXA+GyDtLVGS2q2FfQ7A1+Xt60G+ZZd087pNU8aUvGRL7C/vYZlglTDOgHdago4awYspOmxWqAw3ZA3bZ1yzRnRIhX7rQud3D53qC6ByFZOxwgEKb0Er4QGTl+C0yibyHCyaZwLq9aJefdtorIfFtIKj9c0UjGnscNuDsS1Bq613VQygTBVAW4+ALlXgAqJOSDFafrB8uscHW3nL6Iqa4beNIkd9eL2oqRk2uarf5YmTbt5/lPy5MxiUyhByFKD9lPy5VWCldR6JciU/U9qVfuzqxJdSgTCWKy8TZK4VaGsQvPUefHLBJ3RBpudS3M+2nfC37+7Gnrq37Xxq6NjR9PDA245295O9I+w31s3dEdvztiR5JSALnUFXMYHPSk9NtUIrMAUtDvGWT9fKBctDtiaARDMtQVpwkTuQaJPLsuLWfB3an4w8FvZ3KPMT4EnpL6M+UN+zzoZLKUGmKeH4bCFEaUGl6FMgodDkz9R3/2RB7XxQwnkDSpsAOqcKvBcelDAJMcboiD8vzN+6XX+aiPY6ZGPRARk/fRwnDS4FC0lWNpKxqHL1mfZdy/8d1Odbgvs+YjkdHWyfrin0bbyk4T11V3sV9tZNhdpapyOGbutB96cbUk8kV203UJpQrs87+LFlnx4irAc44GJ1gceC3f0LfvqjPWQRAAA=";

const ONB_DESCARTES: Record<string, string> = {
  too_long: "Mensagem maior que o limite configurado em Moderação.",
  blocked: "Mensagem bloqueada pela lista de bloqueio.",
  user_cooldown: "Intervalo por pessoa: aguarde o intervalo configurado antes de chamar de novo.",
  global_cooldown: "Intervalo no chat: o assistente espera alguns segundos entre respostas.",
  link: "Bloqueio de spam: link bloqueado.",
  caps: "Bloqueio de spam: texto com maiúsculas demais.",
  repeated: "Bloqueio de spam: mensagem repetida.",
  flood: "Bloqueio de spam: mensagens demais em pouco tempo.",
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
  return `testado há ${minutos} min: clique em Testar de novo`;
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
  if (/WebSocket Error/i.test(raw)) return "erro ao conectar com o Streamer.bot";
  if (/closed abnormally/i.test(raw)) return "conexão encerrada pelo Streamer.bot";
  if (/ECONNREFUSED/i.test(raw)) return "conexão recusada (o Streamer.bot está aberto?)";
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
  return `Sem conexão com ${endereco}${motivo}. Confira se o Streamer.bot está aberto e o servidor local (WebSocket Server) está ligado.`;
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

// Um salvar por vez; o segundo clique de um duplo clique (cliques > 1) não anda o guia.
function onbPortao(): (cliques: number, alterado: boolean, salvar: () => Promise<boolean>, seguir: () => void) => Promise<void> {
  let ocupado = false;
  return async (cliques, alterado, salvar, seguir) => {
    if (ocupado || cliques > 1) return;
    ocupado = true;
    try {
      if (!alterado || (await salvar())) seguir();
    } finally {
      ocupado = false;
    }
  };
}

// Escolher um provedor põe o modelo sugerido dele, ou esvazia o campo.
function onbCamposDoProvedor(valor: string, enderecoAtual: string): { baseUrl: string; model: string } {
  const preset = ONB_PRESETS[valor];
  return { baseUrl: preset?.baseUrl ?? enderecoAtual, model: preset?.model ?? "" };
}

function onbGatilhosDoNome(nome: string): string[] {
  const limpo = nome.normalize("NFD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").normalize("NFC");
  return limpo === "" ? [] : [`!${limpo}`, `@${limpo}`];
}

/** `nome` é o último nome que gera gatilhos: eles só o acompanham se ninguém os editou. */
function onbSeguirNome(nomeAnterior: string, nome: string, gatilhos: string[]): { nome: string; gatilhos: string[] } {
  const novos = onbGatilhosDoNome(nome);
  if (novos.length === 0) return { nome: nomeAnterior, gatilhos };
  return { nome, gatilhos: onbGatilhosDoNome(nomeAnterior).join() === gatilhos.join() ? novos : gatilhos };
}

function onbHumor(s: {
  guiaAberto: boolean;
  erroRecente: boolean;
  sbCaiu: boolean;
  pensando: boolean;
  configurado: boolean;
}): { expr: "neutro" | "feliz" | "bravo" | "pensando"; texto: string } {
  if (s.guiaAberto) return { expr: "neutro", texto: ONB_MOODS.primeiroUso };
  if (s.erroRecente) return { expr: "bravo", texto: ONB_MOODS.erro };
  if (s.sbCaiu) return { expr: "bravo", texto: ONB_MOODS.semStreamerbot };
  if (s.pensando) return { expr: "pensando", texto: ONB_MOODS.pensando };
  return s.configurado ? { expr: "feliz", texto: ONB_MOODS.feliz } : { expr: "neutro", texto: ONB_MOODS.primeiroUso };
}

// Mesma regra do servidor para "mesmo endereço".
function onbEnderecoLimpo(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function onbProvedorDoEndereco(url: string): string {
  const limpo = onbEnderecoLimpo(url).toLowerCase();
  return Object.keys(ONB_PRESETS).find((nome) => ONB_PRESETS[nome].baseUrl === limpo) ?? "custom";
}

function onbRotuloProvedor(baseUrl: string): string {
  const provedor = onbProvedorDoEndereco(baseUrl);
  const rotulos: Record<string, string> = {
    ollama: "Ollama (neste PC)",
    lmstudio: "LM Studio (neste PC)",
    openrouter: "OpenRouter",
    groq: "Groq",
    openai: "OpenAI",
  };
  if (rotulos[provedor]) return rotulos[provedor];
  try {
    const host = new URL(baseUrl.trim()).host;
    return host || "Serviço personalizado";
  } catch {
    return "Serviço personalizado";
  }
}

function onbEnderecoLocal(url: string): boolean {
  return /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i.test(url.trim());
}

/**
 * O que o salvar geral manda da IA: só o que a pessoa mudou nos campos do guia desde a última carga,
 * para uma página antiga não sobrescrever o perfil ativado em outro lugar.
 */
function onbLlmParaSalvar(
  carregado: { baseUrl: string; model: string },
  atual: { baseUrl: string; model: string; apiKey: string },
): { baseUrl?: string; model?: string; apiKey?: string } {
  const baseUrl = atual.baseUrl.trim();
  const model = atual.model.trim();
  const apiKey = atual.apiKey.trim();
  // Endereço e chave andam juntos: a chave só vai para o endereço que está na tela.
  if (apiKey !== "") return { baseUrl, model, apiKey };
  if (baseUrl !== carregado.baseUrl.trim()) return { baseUrl, model, apiKey };
  return model !== carregado.model.trim() ? { model } : {};
}

function onbAvisosChave(
  perfil: { baseUrl: string; hasKey: boolean; keyFromEnv: boolean } | undefined,
  endereco: string,
): string[] {
  if (!perfil) return [];
  const mudou = onbEnderecoLimpo(perfil.baseUrl) !== onbEnderecoLimpo(endereco);
  const avisos: string[] = [];
  if (mudou && perfil.hasKey) {
    avisos.push("Mudou o endereço: digite a chave de novo; a chave salva só vale para o endereço antigo.");
  }
  if (perfil.keyFromEnv) {
    avisos.push("A chave deste perfil está configurada no sistema (LLM_API_KEY).");
    if (mudou) avisos.push("Atenção: ao salvar, essa chave do sistema passará a ser usada no novo endereço.");
  }
  return avisos;
}

// Descarta a resposta de um pedido quando a tela que o fez já mudou.
function onbGeracao(): { avancar(): void; marcar(): () => boolean } {
  let atual = 0;
  return {
    avancar: () => void atual++,
    marcar: () => {
      const minha = atual;
      return () => minha === atual;
    },
  };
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

// Outra aba (ou a voz) mudou a configuração: só um formulário sem nada a perder é recarregado sozinho.
function onbAoMudarRevisao(
  carregada: string | undefined,
  atual: string | undefined,
  guiaAberto: boolean,
  sujo: boolean,
): "recarregar" | "avisar" | "" {
  if (!carregada || !atual || carregada === atual) return "";
  if (sujo) return "avisar";
  return guiaAberto ? "" : "recarregar";
}

// Endereço ou modelo vazio: o aviso sai antes de chamar o servidor.
function onbFaltaNaIa(baseUrl: string, model: string): string {
  if (baseUrl.trim() === "") return "Digite o endereço do provedor de IA.";
  return model.trim() === "" ? "Escolha um modelo: clique em Buscar modelos ou digite o nome." : "";
}

// Resposta de teste posterior ao envio. `desde` é o horário (do servidor) da última entrada antes dele:
// o registro tem tamanho limitado, então contar entradas não serve.
function onbRespostaNova<T extends { time: string; kind: string; platform: string }>(entries: T[], desde: string): T | undefined {
  return entries.filter((e) => e.kind === "out" && e.platform === "teste" && e.time > desde).pop();
}
