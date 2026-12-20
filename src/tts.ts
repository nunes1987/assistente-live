import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export const TTS_PRESETS = {
  "francisca-mascote": { voice: "pt-BR-FranciscaNeural", rate: "+15%", pitch: "+25Hz" },
  "francisca-fofinha": { voice: "pt-BR-FranciscaNeural", rate: "+25%", pitch: "+50Hz" },
} as const;

export type TtsPreset = keyof typeof TTS_PRESETS;

export type TtsSynth = (
  text: string,
  voice: string,
  rate: string,
  pitch: string,
  signal: AbortSignal,
) => Promise<Buffer>;

export interface Tts {
  synthesize(text: string, preset: string): Promise<Buffer>;
}

export interface AudioStore {
  put(buf: Buffer): string;
  get(id: string): Buffer | undefined;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const EDGE_TIMEOUT_MS = 10_000;

// Emojis/markdown stay in the bubble text; the voice would read their descriptions, markers and URLs aloud.
export function stripEmoji(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3]/gu, "")
    .replace(/(?:https?:\/\/|www\.)\S*[^\s.,;:!?)\]]/gi, "link") // final punctuation stays
    .replace(/[*_`#]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function escapeSsml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function defaultEdgeSynth(
  text: string,
  voice: string,
  rate: string,
  pitch: string,
  signal: AbortSignal,
): Promise<Buffer> {
  // One instance per call avoids sharing socket state between requests.
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: EDGE_TIMEOUT_MS,
    synthesisTimeoutMs: EDGE_TIMEOUT_MS,
  });
  let audioStream: Readable | undefined;
  const cancelled = () => new Error("Síntese TTS cancelada");
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      const error = cancelled();
      audioStream?.destroy(error);
      tts.close();
      reject(error);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    return await Promise.race([
      (async () => {
        await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        if (signal.aborted) throw cancelled();
        const { audioStream: stream } = tts.toStream(escapeSsml(text), { rate, pitch });
        audioStream = stream;
        const chunks: Buffer[] = [];
        return await new Promise<Buffer>((resolve, reject) => {
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("end", () => resolve(Buffer.concat(chunks)));
          stream.on("error", reject);
        });
      })(),
      aborted,
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    audioStream?.destroy();
    tts.close();
  }
}

export function createTts(
  synth: TtsSynth = defaultEdgeSynth,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Tts {
  return {
    async synthesize(text, preset) {
      const config = Object.hasOwn(TTS_PRESETS, preset) ? TTS_PRESETS[preset as TtsPreset] : undefined;
      if (!config) throw new Error(`Preset de voz desconhecido: ${preset}`);
      const controller = new AbortController();
      const timeoutError = new Error(`TTS excedeu o tempo limite de ${timeoutMs} ms`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let audio: Buffer;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(timeoutError);
          }, timeoutMs);
        });
        audio = await Promise.race([
          synth(text, config.voice, config.rate, config.pitch, controller.signal),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (controller.signal.aborted) throw timeoutError;
      if (audio.length === 0) throw new Error("TTS retornou áudio vazio");
      return audio;
    },
  };
}

export function createAudioStore(max = 10): AudioStore {
  const clips = new Map<string, Buffer>();
  return {
    put(buf) {
      const id = randomUUID();
      clips.set(id, buf);
      if (clips.size > max) {
        const oldest = clips.keys().next().value;
        if (oldest !== undefined) clips.delete(oldest);
      }
      return id;
    },
    get(id) {
      return clips.get(id);
    },
  };
}
