export interface FriendlyErrorContext {
  baseUrl?: string;
  model?: string;
}

export function friendlyError(raw: string, ctx: FriendlyErrorContext = {}): string {
  if (/fetch failed|ECONNREFUSED/i.test(raw)) {
    const where = ctx.baseUrl ? ` em ${ctx.baseUrl}` : "";
    return `Não consegui falar com a IA${where}. Se for o Ollama, abra o programa e tente de novo.`;
  }
  if (/LLM HTTP 404/i.test(raw)) {
    if (ctx.model) {
      return `O modelo ${ctx.model} não está disponível. No Ollama, rode \`ollama pull ${ctx.model}\`.`;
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
  return raw;
}
