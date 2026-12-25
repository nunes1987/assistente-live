import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyConfig } from "./aplicar-config.ts";
import { createChatters } from "./chatters.ts";
import { applyEnvKey, loadConfigOrDefault, saveConfig as writeConfig, configRevision } from "./config.ts";
import type { Config } from "./config.ts";
import { composePersona, createLiveContext, createLiveSettings } from "./contexto.ts";
import { friendlyError, redact } from "./erros.ts";
import { createHistory } from "./historico.ts";
import { createLiveStart, formatUptime } from "./live-start.ts";
import { buildSystemPrompt, createLlm } from "./llm.ts";
import { createModeration } from "./moderation.ts";
import { createObsHealth, HEALTH_LOG_TEXT } from "./obs.ts";
import type { HealthKind, ObsHealth } from "./obs.ts";
import { createAiProfiles } from "./perfis-ia.ts";
import { loadPersona, savePersona as writePersona } from "./persona.ts";
import { createPipeline } from "./pipeline.ts";
import { createSearchSource } from "./search.ts";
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
  // The one config object: a save mutates it in place and every part reads it at use.
  const loaded = loadConfigOrDefault(CONFIG_PATH);
  const config = loaded.config;
  let configured = loaded.configured;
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
  const chatters = createChatters({
    get botName() {
      return config.bot.name;
    },
    get ignoreUsers() {
      return config.bot.ignoreUsers;
    },
  });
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
      // Without address, model and key: the file's active profile stays as it is.
      const { timeoutMs, maxTokens, temperature } = copy.llm;
      const llm = { timeoutMs, maxTokens, temperature };
      writeConfig(CONFIG_PATH, { ...copy, llm, bot: { ...copy.bot, ...fields } }, false, false, false);
    },
  });

  // TAVILY_API_KEY wins over the key saved in config.json (applyEnvKey).
  const currentSearch = createSearchSource(config.search);
  function warnSearchWithoutKey(): void {
    if (config.search.enabled && config.search.apiKey === "") {
      console.log(
        "Pesquisa na internet ativada, mas nenhuma chave da Tavily foi encontrada (nem no config.json nem em TAVILY_API_KEY); a pesquisa fica desligada.",
      );
    }
  }
  warnSearchWithoutKey();

  const pipeline = createPipeline({
    config,
    llm,
    moderation,
    tts,
    audioStore,
    chatters,
    get search() {
      return currentSearch();
    },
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
    get obs() {
      return obs ?? undefined;
    },
    doAction: (name, args, options) => requireStreamerbot().doAction(name, args, options),
    postTwitchChat: async (text) => {
      const actionName = config.streamerbot.replyActions.twitch;
      await requireStreamerbot().doAction(actionName, { message: text });
    },
    chatters,
    liveStart,
    appendNote: createNoteAppender(ANOTACOES_DIR),
    get search() {
      return currentSearch();
    },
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

  function startObs(): void {
    obs?.stop(); // stop() detaches the socket: nothing late reaches the pipeline
    obs = null;
    if (!config.obs.enabled) return;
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

  let streamerbotGeneration = 0;
  function startStreamerbot(): void {
    const generation = ++streamerbotGeneration;
    // disconnect() stops the reconnection at once; the socket closes later, so late events are dropped below.
    void streamerbot?.disconnect();
    streamerbot = null;
    if (!config.streamerbot.enabled) {
      console.log("Streamer.bot desabilitado (streamerbot.enabled = false); use o painel para testar.");
      return;
    }
    const live = () => generation === streamerbotGeneration;
    streamerbot = connectStreamerbot(
      config.streamerbot,
      (msg) => {
        if (live()) pipeline.handle(msg);
      },
      (line) => console.error(line),
      {
        get listenAction() {
          return config.voice.listenAction;
        },
        onListen: () => {
          if (!live() || !config.voice.enabled) return;
          if (!server?.listen()) console.error("Nenhum painel conectado para ouvir o comando de voz.");
        },
        onStreamStart: (startedAt) => {
          if (live()) liveStart.set(startedAt);
        },
        onStreamOffline: () => {
          if (live()) liveStart.clear();
        },
        onGameChange: (name) => {
          if (live()) liveContext.setGame(name);
        },
        onAlert: (alert) => {
          if (live()) pipeline.alert(alert);
        },
      },
    );
  }

  const connectionKeys = () => ({
    streamerbot: JSON.stringify([
      config.streamerbot.enabled,
      config.streamerbot.host,
      config.streamerbot.port,
      config.streamerbot.endpoint,
    ]),
    obs: JSON.stringify([config.obs.enabled, config.obs.host, config.obs.port, config.obs.password]),
  });

  // Runs after config.json was written, so nothing here may fail the save.
  function applySaved(next: Config, retryObs = false): void {
    applyEnvKey(next);
    const before = connectionKeys();
    const changed = applyConfig(config, next);
    configured = true;
    try {
      persona = loadPersona(PERSONA_PATH, PERSONA_TEMPLATE_PATH, config.bot.name);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
    }
    const after = connectionKeys();
    if (after.streamerbot !== before.streamerbot) startStreamerbot();
    if (after.obs !== before.obs || retryObs) startObs();
    if (changed.has("search")) warnSearchWithoutKey();
    pipeline.syncSpontaneous();
    if (changed.has("appearance")) server?.broadcast({ type: "appearance", appearance: config.appearance });
  }

  const testPrompt = (): [string, string] => [
    buildSystemPrompt(config.bot, livePersona()),
    "Painel (teste) disse: diga oi em uma frase",
  ];
  const aiProfiles = createAiProfiles({
    config,
    path: CONFIG_PATH,
    configured: () => configured,
    // Only the llm section: hand edits of the rest of the file still wait for a save or restart.
    apply: (next) => applySaved({ ...structuredClone(config), llm: next.llm }),
    testPrompt,
  });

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
    obsResources: async () => {
      if (!config.obs.enabled || !obs) {
        return {
          connected: false,
          status: "disabled",
          scenes: [],
          sources: [],
          message: "Ligue o OBS em Configurações, salve e tente de novo.",
        };
      }
      const status = obs.status();
      if (status === "auth_failed") {
        return {
          connected: false,
          status: "auth_failed",
          scenes: [],
          sources: [],
          message: "O OBS recusou a senha. Confira a senha na seção OBS, salve e tente de novo.",
        };
      }
      if (status !== "ok") {
        return {
          connected: false,
          status,
          scenes: [],
          sources: [],
          message: "OBS não está conectado. Abra o OBS e confira se a conexão (servidor WebSocket) está ligada.",
        };
      }
      const activeObs = obs;
      try {
        const [scenes, sources] = await Promise.all([activeObs.listScenes(), activeObs.listInputs()]);
        const message =
          scenes.length === 0 && sources.length === 0
            ? "O OBS respondeu, mas não encontrei cenas nem fontes."
            : `Encontrei ${scenes.length} ${scenes.length === 1 ? "cena" : "cenas"} e ${sources.length} ${sources.length === 1 ? "fonte" : "fontes"} no OBS.`;
        return { connected: true, status: "ok", scenes, sources, message };
      } catch {
        return {
          connected: false,
          status: obs ? obs.status() : "disabled",
          scenes: [],
          sources: [],
          message: "Não consegui buscar cenas e fontes do OBS agora. Confira se o OBS está aberto e tente de novo.",
        };
      }
    },
    getConfig: () => {
      const copy = structuredClone(config);
      copy.llm.apiKey = "";
      for (const profile of copy.llm.profiles ?? []) profile.apiKey = "";
      copy.obs.password = "";
      copy.search.apiKey = "";
      return {
        config: copy,
        hasApiKey: (config.llm.profiles ?? []).some((p) => p.id === config.llm.activeProfile && p.apiKey !== ""),
        hasObsPassword: fileHasObsPassword(CONFIG_PATH),
        apiKeyFromEnv: process.env.LLM_API_KEY !== undefined && process.env.LLM_API_KEY !== "",
        searchKeyFromEnv: process.env.TAVILY_API_KEY !== undefined && process.env.TAVILY_API_KEY.trim() !== "",
        searchKeyStored: fileHasSearchKey(CONFIG_PATH),
        configured,
      };
    },
    saveConfig: (input, clearApiKey, clearObsPassword, clearSearchKey) => {
      const saved = writeConfig(CONFIG_PATH, input, clearApiKey, clearObsPassword, clearSearchKey);
      const panelUrl = `http://127.0.0.1:${saved.server.port}/panel`;
      // A new port needs a new process: leave the memory alone and restart.
      const revision = configRevision(saved);
      if (saved.server.port !== config.server.port) return { panelUrl, restarting: true, revision };
      // A refused password stops the OBS client for good: saving again is the user's retry.
      applySaved(saved, obs?.status() === "auth_failed");
      return { panelUrl, restarting: false, revision };
    },
    revision: () => configRevision(config),
    testLlm: async () => {
      try {
        const reply = await llm.ask(...testPrompt());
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
    profiles: aiProfiles,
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

  startObs();
  startStreamerbot();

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
