import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { ChatterDirectory } from "./chatters.ts";
import type { LiveStartStore } from "./live-start.ts";
import { formatUptime } from "./live-start.ts";
import type { ToolDefinition } from "./llm.ts";
import { SEARCH_TOOL } from "./search.ts";
import type { SearchAccess } from "./search.ts";

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "criar_clipe",
      description:
        "Cria um clipe da live na Twitch e manda o link no chat. Use só quando o streamer pedir claramente para criar um clipe.",
      parameters: {
        type: "object",
        properties: {
          titulo: {
            type: "string",
            description: "Título curto do clipe (até 100 caracteres). Se não falar, use o padrão.",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "dar_timeout",
      description:
        "Dá timeout em um usuário do chat recente. Use só quando o streamer pedir claramente para dar timeout ou banir por tempo alguém.",
      parameters: {
        type: "object",
        properties: {
          usuario: { type: "string", description: "Nome ou login do usuário como o streamer falou." },
          segundos: {
            type: "integer",
            minimum: 1,
            description: "Duração do timeout em segundos. Nunca use 0; se o streamer não falou, omita ou use o padrão.",
          },
          motivo: { type: "string", description: "Motivo curto do timeout (opcional)." },
        },
        required: ["usuario"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "anotar_momento",
      description: "Anota um momento da live num arquivo local com o horário e o tempo de live.",
      parameters: {
        type: "object",
        properties: {
          nota: { type: "string", description: "Nota curta de uma linha (até 200 caracteres)." },
        },
      },
    },
  },
];

export const AFK_TOOL: ToolDefinition = {
  type: "function",
  function: {
    name: "modo_afk",
    description:
      "Liga ou desliga o modo AFK (o mascote cuida do chat sozinho enquanto o streamer está ausente); use só quando o streamer disser claramente que vai ficar AFK/ausente (ligado: true) ou que voltou (ligado: false).",
    parameters: {
      type: "object",
      properties: {
        ligado: { type: "boolean", description: "true para ligar o modo AFK, false para desligar." },
      },
      required: ["ligado"],
    },
  },
};

export const FALLBACK_REACTIONS: Record<string, string> = {
  criar_clipe: "[feliz] Já tô clipando!",
  dar_timeout: "[bravo] Deixa comigo!",
  anotar_momento: "[feliz] Anotando!",
  pesquisar_web: "[pensando] Deixa eu ver...",
  modo_afk: "[feliz] Beleza!",
};

const MAX_CLIP_TITLE = 100;
const MAX_TIMEOUT_REASON = 200;
const MAX_NOTE = 200;
const MAX_TIMEOUT_SECONDS = 1209600;
const DEFAULT_CLIP_TITLE = "Momento da live";
const DEFAULT_TIMEOUT_REASON = "Pedido do streamer";

export interface ToolDeps {
  voice: Config["voice"];
  doAction(
    name: string,
    args: Record<string, unknown>,
    options?: { customEventResponse?: boolean },
  ): Promise<unknown>;
  postTwitchChat(text: string): Promise<void>;
  chatters: ChatterDirectory;
  liveStart: LiveStartStore;
  appendNote(fileName: string, line: string): void;
  search?: SearchAccess;
  setAfk?: (on: boolean) => void;
  now?: () => number;
  log?: (line: string) => void;
}

export type ToolResult = Record<string, unknown>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function two(n: number): string {
  return String(n).padStart(2, "0");
}

function isTruthySuccess(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    return lower === "true";
  }
  return false;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("https://")) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export function createNoteAppender(dir: string): (fileName: string, line: string) => void {
  return (fileName, line) => {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, fileName), `${line}\n`, "utf8");
  };
}

export function createTools(deps: ToolDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.error(line));

  async function criarClipe(args: Record<string, unknown>): Promise<ToolResult> {
    const rawTitle = typeof args.titulo === "string" ? args.titulo.trim() : "";
    const title = (rawTitle === "" ? DEFAULT_CLIP_TITLE : rawTitle).slice(0, MAX_CLIP_TITLE);
    let response: unknown;
    try {
      response = await deps.doAction(deps.voice.clipAction, { title }, { customEventResponse: true });
    } catch (err) {
      log(`Falha ao criar clipe: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false };
    }
    const result = asRecord(response);
    const eventArgs = result ? asRecord(result.customEventResponseArgs) : null;
    if (!eventArgs || !isTruthySuccess(eventArgs.createClipSuccess) || !isHttpsUrl(eventArgs.createClipUrl)) {
      log("Clipe não confirmado pelo Streamer.bot");
      return { ok: false };
    }
    const url = eventArgs.createClipUrl;
    let chat = true;
    try {
      await deps.postTwitchChat(`Clipe: ${url}`);
    } catch (err) {
      chat = false;
      log(`Falha ao postar o clipe no chat: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { ok: true, url, chat };
  }

  async function darTimeout(args: Record<string, unknown>): Promise<ToolResult> {
    const usuario = typeof args.usuario === "string" ? args.usuario : "";
    const resolved = deps.chatters.resolve(usuario);
    if (!resolved.ok) {
      if (resolved.motivo === "ambiguo") {
        return { ok: false, motivo: "ambiguo", opcoes: resolved.opcoes };
      }
      return { ok: false, motivo: resolved.motivo };
    }
    const chatter = resolved.chatter;

    let seconds = typeof args.segundos === "number" && Number.isFinite(args.segundos) ? Math.trunc(args.segundos) : 0;
    if (seconds <= 0) seconds = deps.voice.timeoutSeconds;
    seconds = Math.max(1, Math.min(MAX_TIMEOUT_SECONDS, seconds));

    const rawReason = typeof args.motivo === "string" ? args.motivo.trim() : "";
    const reason = (rawReason === "" ? DEFAULT_TIMEOUT_REASON : rawReason).slice(0, MAX_TIMEOUT_REASON);

    if (chatter.platform === "teste") return { ok: false, motivo: "nao_encontrado" };
    const actionName = deps.voice.timeoutActions[chatter.platform];
    try {
      await deps.doAction(actionName, { user: chatter.login ?? chatter.user, duration: seconds, reason });
    } catch (err) {
      log(`Falha ao aplicar timeout: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, motivo: "falha" };
    }
    return { ok: true, usuario: chatter.user, segundos: seconds };
  }

  async function anotarMomento(args: Record<string, unknown>): Promise<ToolResult> {
    const rawNote = typeof args.nota === "string" ? args.nota.replace(/[\r\n]+/g, " ").trim() : "";
    const note = rawNote === "" ? "-" : rawNote.slice(0, MAX_NOTE);
    const date = new Date(now());
    const year = date.getFullYear();
    const month = two(date.getMonth() + 1);
    const day = two(date.getDate());
    const fileName = `${year}-${month}-${day}.txt`;
    const clock = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
    const start = deps.liveStart.get();
    const live = start === null ? null : formatUptime(start, date.getTime());
    const line = `${clock} | live ${live ?? "?"} | ${note}`;
    try {
      deps.appendNote(fileName, line);
    } catch (err) {
      log(`Falha ao anotar momento: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false };
    }
    return { ok: true, arquivo: fileName, live };
  }

  async function pesquisarWeb(args: Record<string, unknown>): Promise<ToolResult> {
    if (!deps.search) return { ok: false, motivo: "ferramenta_desconhecida" };
    const consulta = typeof args.consulta === "string" ? args.consulta : "";
    if (consulta.trim() === "") return { ok: false, erro: "consulta_vazia" };
    deps.search.gate.mark();
    try {
      return { ...(await deps.search.search(consulta)) };
    } catch {
      log("Pesquisa falhou: ferramenta");
      return { ok: false, erro: "indisponivel" };
    }
  }

  async function modoAfk(args: Record<string, unknown>): Promise<ToolResult> {
    if (!deps.setAfk) return { ok: false, motivo: "ferramenta_desconhecida" };
    if (typeof args.ligado !== "boolean") return { ok: false, motivo: "argumento_invalido" };
    deps.setAfk(args.ligado);
    return { ok: true, ligado: args.ligado };
  }

  async function execute(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const safeArgs = asRecord(args) ?? {};
    switch (name) {
      case "criar_clipe":
        return criarClipe(safeArgs);
      case "dar_timeout":
        return darTimeout(safeArgs);
      case "anotar_momento":
        return anotarMomento(safeArgs);
      case "pesquisar_web":
        return pesquisarWeb(safeArgs);
      case "modo_afk":
        return modoAfk(safeArgs);
      default:
        return { ok: false, motivo: "ferramenta_desconhecida" };
    }
  }

  let definitions = TOOL_DEFINITIONS;
  if (deps.search) definitions = [...definitions, SEARCH_TOOL];
  if (deps.setAfk) definitions = [...definitions, AFK_TOOL];
  return { definitions, execute };
}

export type Tools = ReturnType<typeof createTools>;
