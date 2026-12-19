import { readFileSync } from "node:fs";
import { loadConfigOrDefault, saveConfig as writeConfig } from "./config.ts";
import { buildSystemPrompt, createLlm } from "./llm.ts";
import { createModeration } from "./moderation.ts";
import { loadPersona, savePersona as writePersona } from "./persona.ts";
import { createPipeline } from "./pipeline.ts";
import { connectStreamerbot } from "./streamerbot.ts";
import type { StreamerbotConnection } from "./streamerbot.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, StartedServer } from "./server.ts";
import { createAudioStore, createTts } from "./tts.ts";

const CONFIG_PATH = "config.json";
const PERSONA_PATH = "personalidade.md";
const PERSONA_TEMPLATE_PATH = "personalidade.exemplo.md";
const TTS_TEST_TEXT = "Oi, tripulação! Essa é a minha voz.";

function fileHasApiKey(path: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { llm?: { apiKey?: unknown } } | null;
    return typeof raw?.llm?.apiKey === "string" && raw.llm.apiKey !== "";
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const { config, configured } = loadConfigOrDefault(CONFIG_PATH);
  let persona = loadPersona(PERSONA_PATH, PERSONA_TEMPLATE_PATH, config.bot.name);
  const llm = createLlm(config.llm);
  const moderation = createModeration(config.moderation);
  const tts = createTts();
  const audioStore = createAudioStore();

  let server: StartedServer | null = null;
  let streamerbot: StreamerbotConnection | null = null;

  const pipeline = createPipeline({
    config,
    llm,
    moderation,
    tts,
    audioStore,
    getPersona: () => persona,
    overlay: { broadcast: (msg) => server?.broadcast(msg) },
    reply: async (platform, text, user) => {
      if (!streamerbot) throw new Error("Streamer.bot desabilitado na configuração");
      await streamerbot.reply(platform, text, user);
    },
  });

  let closing = false;
  const shutdown = async (code: number) => {
    if (closing) return;
    closing = true;
    await streamerbot?.disconnect();
    await server?.close();
    process.exit(code);
  };

  const admin: ServerAdmin = {
    configured: () => configured,
    streamerbotStatus: () => {
      if (!config.streamerbot.enabled) return "disabled";
      return streamerbot ? streamerbot.status() : "connecting";
    },
    getConfig: () => {
      const copy = structuredClone(config);
      copy.llm.apiKey = "";
      return {
        config: copy,
        hasApiKey: fileHasApiKey(CONFIG_PATH),
        apiKeyFromEnv: process.env.LLM_API_KEY !== undefined && process.env.LLM_API_KEY !== "",
        configured,
      };
    },
    saveConfig: (input, clearApiKey) => {
      const saved = writeConfig(CONFIG_PATH, input, clearApiKey);
      return { panelUrl: `http://127.0.0.1:${saved.server.port}/panel` };
    },
    testLlm: async () => {
      try {
        const reply = await llm.ask(buildSystemPrompt(config.bot, persona), "Painel (teste) disse: diga oi em uma frase");
        if (reply === null) return { ok: false, error: "LLM não retornou resposta" };
        return { ok: true, text: reply.text, expression: reply.expression };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    testTts: async (preset) => {
      try {
        const audio = await tts.synthesize(TTS_TEST_TEXT, preset ?? config.tts.preset);
        return { ok: true, audio: `/audio/${audioStore.put(audio)}.mp3` };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    getPersona: () => persona,
    savePersona: (text) => {
      persona = writePersona(PERSONA_PATH, text);
    },
    onSaved: () => {
      setTimeout(() => void shutdown(75), 300);
    },
  };

  server = await startServer({
    port: config.server.port,
    pipeline,
    admin,
    audio: audioStore,
    appearance: () => config.appearance,
  });

  if (config.streamerbot.enabled) {
    streamerbot = connectStreamerbot(config.streamerbot, (msg) => pipeline.handle(msg));
  } else {
    console.log("Streamer.bot desabilitado (streamerbot.enabled = false); use o painel para testar.");
  }

  const base = `http://127.0.0.1:${server.port}`;
  console.log(`Overlay (OBS): ${base}/overlay`);
  console.log(`Painel:        ${base}/panel`);
  if (!configured) {
    console.log("Primeira execução: abra o painel para configurar.");
  }

  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
