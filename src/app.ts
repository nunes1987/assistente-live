import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createChatters } from "./chatters.ts";
import { loadConfigOrDefault, saveConfig as writeConfig } from "./config.ts";
import { composePersona, createLiveContext, createLiveSettings } from "./contexto.ts";
import { friendlyError, redact } from "./erros.ts";
import { createHistory } from "./historico.ts";
import { createLiveStart, formatUptime } from "./live-start.ts";
import { buildSystemPrompt, createLlm } from "./llm.ts";
import { createModeration } from "./moderation.ts";
import { createObsHealth, HEALTH_LOG_TEXT } from "./obs.ts";
import type { HealthKind, ObsHealth } from "./obs.ts";
import { loadPersona, savePersona as writePersona } from "./persona.ts";
import { createPipeline } from "./pipeline.ts";
import { createSearch, createSearchGate } from "./search.ts";
import type { SearchAccess } from "./search.ts";
import { connectStreamerbot, similarActionNames } from "./streamerbot.ts";
import type { StreamerbotConnection } from "./streamerbot.ts";
import { startServer } from "./server.ts";
import type { AdminStreamerbotInfo, ServerAdmin, StartedServer } from "./server.ts";
import { createNoteAppender, createTools } from "./tools.ts";
import { createAudioStore, createTts } from "./tts.ts";
import { createViewerMemory } from "./viewers.ts";
import { createVoice } from "./voice.ts";

const CONFIG_PATH = "config.json";
const PERSONA_PATH = "personalidade.md";
const PERSONA_TEMPLATE_PATH = "personalidade.exemplo.md";
const ANOTACOES_DIR = "anotacoes";
const VIEWERS_PATH = join("memoria", "viewers.json");
const TTS_TEST_TEXT = "Oi, tripulação! Essa é a minha voz.";
const TEST_REPLY_TEXT = "Teste do assistente: se você está lendo isso no chat, deu certo!";
const NOT_CONNECTED_FRIENDLY =
  "Abra o Streamer.bot e confira o host e a porta nas Configurações; depois tente de novo.";
const HEALTH_LINES: Record<HealthKind, string> = {
  reconectando: "Opa, a live tá reconectando... segura aí, galera!",
  quadros: "Ei, a conexão tá engasgando, a live tá perdendo quadros!",
  obs_caiu: "Xi, perdi o contato com o OBS!",
};

function fileHasApiKey(path: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { llm?: { apiKey?: unknown } } | null;
    return typeof raw?.llm?.apiKey === "string" && raw.llm.apiKey !== "";
  } catch {
    return false;
  }
}

function fileHasObsPassword(path: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { obs?: { password?: unknown } } | null;
    return typeof raw?.obs?.password === "string" && raw.obs.password !== "";
  } catch {
    return false;
  }
}

function fileHasSearchKey(path: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { search?: { apiKey?: unknown } } | null;
    return typeof raw?.search?.apiKey === "string" && raw.search.apiKey.trim() !== "";
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const { config, configured } = loadConfigOrDefault(CONFIG_PATH);
  let persona = loadPersona(PERSONA_PATH, PERSONA_TEMPLATE_PATH, config.bot.name);
  const llm = createLlm(config.llm);
  const moderation = createModeration(config.moderation);
  const viewers = createViewerMemory({
    filePath: VIEWERS_PATH,
    moderation,
    onError: (message) => console.error(message),
    enabled: () => config.memory.enabled,
  });
  const tts = createTts();
  const audioStore = createAudioStore();

  let server: StartedServer | null = null;
  let streamerbot: StreamerbotConnection | null = null;
  let obs: ObsHealth | null = null;
  const chatters = createChatters({ botName: config.bot.name, ignoreUsers: config.bot.ignoreUsers });
  const liveStart = createLiveStart(join(ANOTACOES_DIR, ".inicio-live.json"));

  const history = createHistory();
  const liveContext = createLiveContext({
    uptime: () => {
      const start = liveStart.get();
      return start === null ? null : formatUptime(start, Date.now());
    },
  });
  const livePersona = () => composePersona(persona, config.bot.behavior, liveContext.describe());
  const liveSettings = createLiveSettings({
    config,
    context: liveContext,
    configured: () => configured,
    persist: (fields) => {
      // Never write the in-memory config: it may hold keys that came from env vars.
      const copy = admin.getConfig().config;
      writeConfig(CONFIG_PATH, { ...copy, bot: { ...copy.bot, ...fields } }, false, false, false);
    },
  });

  // TAVILY_API_KEY wins over the key saved in config.json (env applied by loadConfigOrDefault).
  const tavilyKey = config.search.apiKey;
  const search: SearchAccess | undefined =
    config.search.enabled && tavilyKey !== ""
      ? {
          ...createSearch({ apiKey: tavilyKey }),
          gate: createSearchGate(config.search.cooldownSeconds * 1000, Date.now),
        }
      : undefined;
  if (config.search.enabled && tavilyKey === "") {
    console.log(
      "Pesquisa na internet ativada, mas nenhuma chave da Tavily foi encontrada (nem no config.json nem em TAVILY_API_KEY); a pesquisa fica desligada.",
    );
  }

  const pipeline = createPipeline({
    config,
    llm,
    moderation,
    tts,
    audioStore,
    chatters,
    search,
    viewers,
    history,
    getPersona: livePersona,
    overlay: { broadcast: (msg) => server?.broadcast(msg) },
    reply: async (platform, text, user) => {
      if (!streamerbot) throw new Error("Streamer.bot desabilitado na configuração");
      await streamerbot.reply(platform, text, user);
    },
  });

  function requireStreamerbot(): StreamerbotConnection {
    if (!streamerbot) throw new Error("Streamer.bot desabilitado na configuração");
    return streamerbot;
  }

  const tools = createTools({
    voice: config.voice,
    doAction: (name, args, options) => requireStreamerbot().doAction(name, args, options),
    postTwitchChat: async (text) => {
      const actionName = config.streamerbot.replyActions.twitch;
      await requireStreamerbot().doAction(actionName, { message: text });
    },
    chatters,
    liveStart,
    appendNote: createNoteAppender(ANOTACOES_DIR),
    search,
    setAfk: (on) => pipeline.setAfk(on),
    setBehavior: (behavior) => void liveSettings.apply({ behavior }),
  });

  const voice = createVoice({
    llm,
    tools,
    getPersona: livePersona,
    chatters,
    history,
    speak: (text, expression) => pipeline.speak(text, expression),
    record: (text) => pipeline.record("voice", "voz", "Streamer", text),
  });

  if (config.obs.enabled) {
    obs = createObsHealth({
      config: config.obs,
      onWarning: (kind) => {
        pipeline.record("error", "saude", "OBS", HEALTH_LOG_TEXT[kind]);
        if (!pipeline.state().muted) {
          void pipeline.speak(HEALTH_LINES[kind], "pensando").catch(() => {});
        }
      },
      onLog: (text) => {
        pipeline.record("error", "saude", "OBS", text);
        console.error(text);
      },
    });
    obs.start();
  }

  let closing = false;
  const shutdown = async (code: number) => {
    if (closing) return;
    closing = true;
    obs?.stop();
    viewers.flush();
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
    streamerbotInfo: () => {
      const base = { host: config.streamerbot.host, port: config.streamerbot.port };
      if (!config.streamerbot.enabled) return { status: "disabled", ...base };
      const status = streamerbot ? streamerbot.status() : "connecting";
      const extra = streamerbot?.info?.() ?? {};
      const info: AdminStreamerbotInfo = { status, ...base };
      if (extra.name !== undefined) info.name = extra.name;
      if (extra.version !== undefined) info.version = extra.version;
      if (extra.lastError !== undefined) info.lastError = extra.lastError;
      return info;
    },
    checkActions: async () => {
      const expected = [
        { platform: "twitch" as const, name: config.streamerbot.replyActions.twitch },
        { platform: "youtube" as const, name: config.streamerbot.replyActions.youtube },
        { platform: "kick" as const, name: config.streamerbot.replyActions.kick },
      ];
      const names = expected.map((item) => item.name);
      if (!config.streamerbot.enabled || !streamerbot || streamerbot.status() !== "connected") {
        return {
          connected: false,
          expected,
          missing: names,
          found: [],
          message:
            "Streamer.bot não está conectado. Abra o Streamer.bot e confira o host e a porta nas Configurações.",
          similar: [],
        };
      }
      try {
        const all = streamerbot.getActions ? await streamerbot.getActions() : [];
        const unique = (list: string[]) => [...new Set(list)];
        const found = unique(expected.filter((item) => all.includes(item.name)).map((item) => item.name));
        const missing = unique(expected.filter((item) => !all.includes(item.name)).map((item) => item.name));
        return {
          connected: true,
          expected,
          missing,
          found,
          message:
            missing.length === 0
              ? "Todas as ações de resposta existem no Streamer.bot."
              : `Faltam estas ações no Streamer.bot: ${missing.join(", ")}. Crie cada uma com o nome exato.`,
          similar: similarActionNames(names, all),
        };
      } catch {
        return {
          connected: false,
          expected,
          missing: names,
          found: [],
          message: "Não consegui listar as ações do Streamer.bot. Confira se ele está aberto e conectado e tente de novo.",
          similar: [],
        };
      }
    },
    testReply: async (platform) => {
      const action = config.streamerbot.replyActions[platform];
      if (!config.streamerbot.enabled) {
        return {
          ok: false,
          error: "Streamer.bot desabilitado na configuração",
          friendly: "Ative o Streamer.bot nas Configurações e abra o programa; depois tente de novo.",
        };
      }
      if (!streamerbot || streamerbot.status() !== "connected") {
        return { ok: false, error: "Streamer.bot não está conectado", friendly: NOT_CONNECTED_FRIENDLY };
      }
      try {
        await streamerbot.doAction(action, { message: TEST_REPLY_TEXT, user: "Painel" });
        return { ok: true, action };
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          error: redact(raw),
          friendly: friendlyError(raw, { baseUrl: config.llm.baseUrl, model: config.llm.model }),
        };
      }
    },
    obsStatus: () => obs?.status() ?? "disabled",
    getConfig: () => {
      const copy = structuredClone(config);
      copy.llm.apiKey = "";
      copy.obs.password = "";
      copy.search.apiKey = "";
      return {
        config: copy,
        hasApiKey: fileHasApiKey(CONFIG_PATH),
        hasObsPassword: fileHasObsPassword(CONFIG_PATH),
        apiKeyFromEnv: process.env.LLM_API_KEY !== undefined && process.env.LLM_API_KEY !== "",
        searchKeyFromEnv: process.env.TAVILY_API_KEY !== undefined && process.env.TAVILY_API_KEY.trim() !== "",
        searchKeyStored: fileHasSearchKey(CONFIG_PATH),
        configured,
      };
    },
    saveConfig: (input, clearApiKey, clearObsPassword, clearSearchKey) => {
      const saved = writeConfig(CONFIG_PATH, input, clearApiKey, clearObsPassword, clearSearchKey);
      return { panelUrl: `http://127.0.0.1:${saved.server.port}/panel` };
    },
    testLlm: async () => {
      try {
        const reply = await llm.ask(buildSystemPrompt(config.bot, livePersona()), "Painel (teste) disse: diga oi em uma frase");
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
    viewers: {
      list: () => viewers.list(200),
      forget: (key) => viewers.forget(key),
      clear: () => viewers.clear(),
    },
    liveSettings: () => liveSettings.state(),
    applyLiveSettings: (patch) => liveSettings.apply(patch),
    onSaved: () => {
      setTimeout(() => void shutdown(75), 300);
    },
  };

  try {
    server = await startServer({
      port: config.server.port,
      pipeline,
      admin,
      audio: audioStore,
      appearance: () => config.appearance,
      voice: {
        enabled: () => config.voice.enabled,
        start: (text) => voice.start(text),
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      console.error(
        `A porta ${config.server.port} já está em uso. Feche o outro assistente ou mude server.port no config.json.`,
      );
      process.exit(1);
    }
    throw err;
  }

  if (config.streamerbot.enabled) {
    streamerbot = connectStreamerbot(config.streamerbot, (msg) => pipeline.handle(msg), (line) => console.error(line), {
      listenAction: config.voice.listenAction,
      onListen: () => {
        if (!config.voice.enabled) return;
        if (!server?.listen()) console.error("Nenhum painel conectado para ouvir o comando de voz.");
      },
      onStreamStart: (startedAt) => liveStart.set(startedAt),
      onStreamOffline: () => liveStart.clear(),
      onGameChange: (name) => liveContext.setGame(name),
      onAlert: (alert) => pipeline.alert(alert),
    });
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
