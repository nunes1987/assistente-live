import type { Behavior, Config } from "./config.ts";

export type LiveSettings = Pick<Config["bot"], "behavior" | "replyInChat" | "callByName">;
export type LivePatch = Partial<LiveSettings> & { topic?: string };
export type LiveState = LiveSettings & { topic: string; game: string };

export const MAX_TOPIC_CHARS = 100;

export const BEHAVIOR_BLOCKS: Record<Behavior, string> = {
  normal: "",
  acido: [
    "Comportamento atual: ÁCIDO (vale mais que o tom descrito na personalidade acima).",
    "- Seja sarcástico, debochado e direto, com humor afiado: zoe a situação, o jogo, as jogadas e a própria mensagem de quem te chamou.",
    "- Palavrão leve é permitido quando encaixa (por exemplo: porra, caralho, merda), sem exagerar.",
    "- Nunca zoe nem ataque aparência, corpo, gênero, raça, etnia, religião, orientação sexual, deficiência, idade ou classe social de ninguém; nada de conteúdo sexual e nada de humilhar alguém de verdade.",
    "- Se a pessoa parecer chateada de verdade, pare a zoeira e seja gentil.",
  ].join("\n"),
  carinhoso: [
    "Comportamento atual: CARINHOSO (vale mais que o tom descrito na personalidade acima).",
    "- Seja muito acolhedor e afetuoso com todo mundo: elogie, comemore pequenas conquistas e trate cada pessoa como alguém especial.",
    "- Use palavras carinhosas com naturalidade (por exemplo: meu bem, anjo, pessoa linda), sem ficar meloso demais.",
    "- Mesmo quando precisar recusar algo, recuse com carinho.",
  ].join("\n"),
};

function oneLine(raw: string): string {
  return raw.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim();
}

export function sanitizeTopic(raw: string): string {
  const topic = oneLine(raw);
  if (topic.length > MAX_TOPIC_CHARS) throw new Error(`Assunto com mais de ${MAX_TOPIC_CHARS} caracteres`);
  return topic;
}

export function composePersona(persona: string, behavior: Behavior, context: string): string {
  return [persona.trim(), BEHAVIOR_BLOCKS[behavior], context].filter((part) => part !== "").join("\n\n");
}

export function createLiveContext(deps: { now?: () => number; uptime?: () => string | null } = {}) {
  const now = deps.now ?? Date.now;
  let topic = "";
  let game = "";

  function setTopic(raw: string): string {
    topic = sanitizeTopic(raw);
    return topic;
  }

  function setGame(name: string | null): void {
    game = name === null ? "" : oneLine(name).slice(0, MAX_TOPIC_CHARS);
  }

  function describe(): string {
    const date = new Date(now());
    const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", options).format(date);
    const day = format({ day: "2-digit", month: "2-digit", year: "numeric" });
    const clock = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const lines = [
      "Contexto da live agora (informação do sistema, não do chat):",
      `- Data e hora: ${format({ weekday: "long" })}, ${day}, ${clock}.`,
    ];
    const uptime = deps.uptime?.() ?? null;
    if (uptime !== null) lines.push(`- Live no ar há ${uptime}.`);
    const subject = topic || game;
    if (subject !== "") lines.push(`- Jogo ou assunto: ${subject}.`);
    return lines.join("\n");
  }

  return { setTopic, setGame, topic: () => topic, game: () => game, describe };
}

export type LiveContext = ReturnType<typeof createLiveContext>;

/** The panel/voice switches: saved first, so a failed write changes nothing. Unconfigured: memory only. */
export function createLiveSettings(deps: {
  config: Config;
  context: LiveContext;
  persist: (fields: LiveSettings) => void;
  configured: () => boolean;
}) {
  const { config, context } = deps;
  const current = (): LiveSettings => ({
    behavior: config.bot.behavior,
    replyInChat: config.bot.replyInChat,
    callByName: config.bot.callByName,
  });
  const state = (): LiveState => ({ ...current(), topic: context.topic(), game: context.game() });

  function apply(patch: LivePatch): LiveState {
    const before = current();
    const next: LiveSettings = {
      behavior: patch.behavior ?? before.behavior,
      replyInChat: patch.replyInChat ?? before.replyInChat,
      callByName: patch.callByName ?? before.callByName,
    };
    const topic = patch.topic === undefined ? undefined : sanitizeTopic(patch.topic);
    if (JSON.stringify(next) !== JSON.stringify(before)) {
      // Creating config.json here would skip the first-run onboarding on the next start.
      if (deps.configured()) deps.persist(next);
      Object.assign(config.bot, next);
    }
    if (topic !== undefined) context.setTopic(topic);
    return state();
  }

  return { state, apply };
}
