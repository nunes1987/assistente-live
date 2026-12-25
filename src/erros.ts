export interface FriendlyErrorContext {
  baseUrl?: string;
  model?: string;
}

const EXPLICIT_REDACT_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+\S+/gi, "[oculto]"],
  [/sk-[A-Za-z0-9_-]{8,}/g, "[oculto]"],
  [/tvly-[A-Za-z0-9_-]{8,}/g, "[oculto]"],
  [/\b(?:api[_-]?key|key|token|authorization|password|senha)\s*[:=]\s*[^&\s]+/gi, "[oculto]"],
  [/\/\/[^/\s:@]+:[^/\s@]+@/g, "//[oculto]@"],
  [/[A-Fa-f0-9]{32,}/g, "[oculto]"],
];

const REDACT_PATTERNS: Array<[RegExp, string]> = [
  ...EXPLICIT_REDACT_PATTERNS,
  [/[A-Za-z0-9+/=_-]{32,}/g, "[oculto]"],
];

const FALLBACK_MAX_CHARS = 300;
const CTX_MAX_CHARS = 120;

function applyPatterns(text: string, patterns: Array<[RegExp, string]>): string {
  let out = text;
  for (const [pattern, replacement] of patterns) out = out.replace(pattern, replacement);
  return out;
}

export function redact(text: string): string {
  return applyPatterns(text, REDACT_PATTERNS);
}

function cleanCtx(text: string, full = false): string {
  const limpo = full ? redact(text) : applyPatterns(text, EXPLICIT_REDACT_PATTERNS);
  return limpo.length > CTX_MAX_CHARS ? limpo.slice(0, CTX_MAX_CHARS) : limpo;
}

export function friendlyError(raw: string, ctx: FriendlyErrorContext = {}): string {
  if (/fetch failed|ECONNREFUSED/i.test(raw)) {
    const where = ctx.baseUrl ? ` em ${cleanCtx(ctx.baseUrl, true)}` : "";
    return `Não consegui falar com a IA${where}. Se for o Ollama, abra o programa e tente de novo.`;
  }
  if (/LLM HTTP 404/i.test(raw)) {
    if (ctx.model) {
      const modelo = cleanCtx(ctx.model);
      return `O modelo ${modelo} não está disponível. No Ollama, rode \`ollama pull ${modelo}\`.`;
    }
    return "O modelo configurado não está disponível. No Ollama, rode `ollama pull <modelo>`.";
  }
  if (/\b(401|403)\b/.test(raw)) {
    return "A chave de API foi recusada. Confira a chave e o provedor nas Configurações.";
  }
  if (/\b429\b/.test(raw)) {
    return "Limite de requisições atingido. Aguarde um pouco e tente de novo.";
  }
  if (/timeout|timed out|abort/i.test(raw)) {
    return "A IA demorou demais para responder. Aumente o limite de tempo ou escolha um modelo menor.";
  }
  if (/Request failed/i.test(raw)) {
    return "O Streamer.bot recusou a ação. O nome da ação precisa ser EXATAMENTE o que está no painel.";
  }
  const limpo = redact(raw);
  return limpo.length > FALLBACK_MAX_CHARS ? `${limpo.slice(0, FALLBACK_MAX_CHARS)}…` : limpo;
}
