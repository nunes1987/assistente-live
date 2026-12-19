import { buildSystemPrompt } from "./llm.ts";
import type { Config } from "./config.ts";
import type { Expression, Llm } from "./llm.ts";
import type { Moderation } from "./moderation.ts";
import { extractPrompt } from "./trigger.ts";
import type { ChatterDirectory } from "./chatters.ts";

export type Platform = "twitch" | "youtube" | "kick" | "teste";

export interface ChatMessage {
  platform: Platform;
  userId: string;
  user: string;
  text: string;
  isMod: boolean;
  isBroadcaster: boolean;
  login?: string;
}

export type LogKind = "in" | "out" | "drop" | "error" | "voice";

export interface LogEntry {
  time: string;
  kind: LogKind;
  platform: string;
  user: string;
  text: string;
}

export type OverlayMessage =
  | { type: "thinking" }
  | { type: "say"; text: string; expression: Expression; audio?: string }
  | { type: "idle" }
  | { type: "listening"; on: boolean };

export interface PipelineDeps {
  config: Config;
  llm: Llm;
  moderation: Moderation;
  overlay: { broadcast(msg: OverlayMessage): void };
  reply(platform: Exclude<Platform, "teste">, text: string, user: string): Promise<void>;
  getPersona: () => string;
  tts?: { synthesize(text: string, preset: string): Promise<Buffer> };
  audioStore?: { put(buf: Buffer): string };
  now?: () => number;
  chatters?: ChatterDirectory;
}

export interface Pipeline {
  handle(msg: ChatMessage): void;
  setMuted(muted: boolean): void;
  state(): { muted: boolean; log: LogEntry[] };
  record(kind: LogKind, platform: string, user: string, text: string): void;
  speak(text: string, expression: Expression): Promise<void>;
}

const LOG_LIMIT = 50;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createPipeline(deps: PipelineDeps): Pipeline {
  const { config, llm, moderation, overlay, reply, getPersona, tts, audioStore } = deps;
  const now = deps.now ?? Date.now;
  const ignoreUsers = new Set(config.bot.ignoreUsers.map((name) => name.trim().toLowerCase()));

  let muted = false;
  const log: LogEntry[] = [];
  const queue: Array<{ msg: ChatMessage; prompt: string }> = [];
  let running = false;

  function record(kind: LogKind, platform: string, user: string, text: string): void {
    log.push({ time: new Date(now()).toISOString(), kind, platform, user, text });
    if (log.length > LOG_LIMIT) log.shift();
  }

  function addLog(kind: LogKind, msg: ChatMessage, text: string): void {
    record(kind, msg.platform, msg.user, text);
  }

  async function speakText(
    rawText: string,
    expression: Expression,
    platform: Platform,
    onTtsError: (text: string) => void,
  ): Promise<boolean> {
    const checked = moderation.checkOutput(rawText);
    if (!checked.ok) return false;

    const text = moderation.truncate(rawText, platform);
    const say: Extract<OverlayMessage, { type: "say" }> = {
      type: "say",
      text,
      expression,
    };
    if (config.tts.enabled && tts && audioStore) {
      try {
        const audio = await tts.synthesize(text, config.tts.preset);
        say.audio = `/audio/${audioStore.put(audio)}.mp3`;
      } catch (err) {
        onTtsError(`tts: ${errorText(err)}`);
      }
    }
    overlay.broadcast(say);
    return true;
  }

  function broadcastIdle(): void {
    try {
      overlay.broadcast({ type: "idle" });
    } catch {
      // overlay failure must never take down the pipeline
    }
  }

  async function runJob(msg: ChatMessage, prompt: string): Promise<void> {
    if (muted) {
      addLog("drop", msg, "muted");
      return;
    }

    overlay.broadcast({ type: "thinking" });

    let result;
    try {
      result = await llm.ask(buildSystemPrompt(config.bot, getPersona()), `${msg.user} (${msg.platform}) disse: ${prompt}`);
    } catch (err) {
      addLog("error", msg, errorText(err));
      broadcastIdle();
      return;
    }
    if (result === null) {
      addLog("error", msg, "LLM não retornou resposta");
      broadcastIdle();
      return;
    }

    const spoke = await speakText(result.text, result.expression, msg.platform, (text) => addLog("error", msg, text));
    if (!spoke) {
      addLog("drop", msg, "output_blocked");
      broadcastIdle();
      return;
    }
    const text = moderation.truncate(result.text, msg.platform);

    if (msg.platform !== "teste") {
      try {
        await reply(msg.platform, text, msg.user);
      } catch (err) {
        addLog("error", msg, errorText(err));
      }
    }

    addLog("out", msg, text);
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        const job = queue.shift()!;
        try {
          await runJob(job.msg, job.prompt);
        } catch (err) {
          // A job must never reject the queue and kill the process.
          addLog("error", job.msg, errorText(err));
          broadcastIdle();
        }
      }
    } finally {
      running = false;
    }
  }

  function handle(msg: ChatMessage): void {
    deps.chatters?.record(msg);
    if (ignoreUsers.has(msg.user.trim().toLowerCase())) return;
    const prompt = extractPrompt(msg.text, config.bot.triggers);
    if (prompt === null) return;

    if (muted) {
      addLog("drop", msg, "muted");
      return;
    }

    if (queue.length + (running ? 1 : 0) >= config.moderation.maxQueue) {
      addLog("drop", msg, "queue_full");
      return;
    }

    const checked = moderation.checkInput(msg, prompt);
    if (!checked.ok) {
      addLog("drop", msg, checked.reason);
      return;
    }

    addLog("in", msg, prompt);
    queue.push({ msg, prompt });
    void drain();
  }

  function setMuted(value: boolean): void {
    muted = value;
  }

  function state(): { muted: boolean; log: LogEntry[] } {
    return { muted, log: [...log] };
  }

  async function speak(text: string, expression: Expression): Promise<void> {
    const spoke = await speakText(text, expression, "twitch", (entry) => record("error", "voz", "Streamer", entry));
    if (!spoke) record("voice", "voz", "Streamer", "output_blocked");
  }

  return { handle, setMuted, state, record, speak };
}
