import { loadConfig } from "./config.ts";
import { createLlm } from "./llm.ts";
import { createModeration } from "./moderation.ts";
import { createPipeline } from "./pipeline.ts";
import { connectStreamerbot } from "./streamerbot.ts";
import type { StreamerbotConnection } from "./streamerbot.ts";
import { startServer } from "./server.ts";
import type { StartedServer } from "./server.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const llm = createLlm(config.llm);
  const moderation = createModeration(config.moderation);

  let server: StartedServer | null = null;
  let streamerbot: StreamerbotConnection | null = null;

  const pipeline = createPipeline({
    config,
    llm,
    moderation,
    overlay: { broadcast: (msg) => server?.broadcast(msg) },
    reply: async (platform, text, user) => {
      if (!streamerbot) throw new Error("Streamer.bot desabilitado na configuração");
      await streamerbot.reply(platform, text, user);
    },
  });

  server = await startServer({ port: config.server.port, pipeline });

  if (config.streamerbot.enabled) {
    streamerbot = connectStreamerbot(config.streamerbot, (msg) => pipeline.handle(msg));
  } else {
    console.log("Streamer.bot desabilitado (streamerbot.enabled = false); use o painel para testar.");
  }

  const base = `http://127.0.0.1:${server.port}`;
  console.log(`Overlay (OBS): ${base}/overlay`);
  console.log(`Painel:        ${base}/panel`);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await streamerbot?.disconnect();
    await server?.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
