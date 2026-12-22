// Testes independentes da entrega A (salvar sem reiniciar e perfis de IA), contra o app de verdade.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { DEFAULT_CONFIG } from "./config.ts";
import { createPipeline } from "./pipeline.ts";
import { createModeration } from "./moderation.ts";
import { SPONTANEOUS_TICK_MS } from "./spontaneous.ts";

const APP_PATH = fileURLToPath(new URL("./app.ts", import.meta.url));
const A_KEY = "chave-falsa-A-1111";
const B_KEY = "chave-falsa-B-2222";
const ENV_KEY = "chave-falsa-ENV-3333";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until(condition: () => unknown, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail(`tempo esgotado esperando: ${what}`);
    await sleep(20);
  }
}

// ---------- provedor falso ----------

interface Call {
  url: string;
  auth: string | undefined;
  body: string;
}
type Respond = (res: ServerResponse, call: Call) => void;

const chatOk = (res: ServerResponse, text: string) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: `[feliz] ${text}` } }] }));
};

async function fakeProvider(name: string, respond?: Respond) {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const call = { url: req.url ?? "", auth: req.headers.authorization, body };
      calls.push(call);
      if (respond) return respond(res, call);
      if (call.url.endsWith("/models")) return void res.end(JSON.stringify({ data: [{ id: `modelo-${name}` }] }));
      chatOk(res, `resposta de ${name}`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close() {
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}

// ---------- app de verdade ----------

async function freePort(): Promise<number> {
  for (;;) {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((done) => server.close(() => done()));
    if (port !== 3737) return port;
  }
}

type Reply = { status: number; body: any; text: string; headers: IncomingHttpHeaders };

function http(
  port: number,
  method: string,
  path: string,
  payload?: string,
  headers: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        agent: false, // recusas fecham a conexão: cada pedido abre a sua
        headers: {
          ...(payload === undefined
            ? {}
            : {
                "Content-Type": "application/json",
                ...(headers["Transfer-Encoding"] ? {} : { "Content-Length": String(Buffer.byteLength(payload)) }),
              }),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          let body: unknown = null;
          try {
            body = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode ?? 0, body, text, headers: res.headers });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

function baseFile(llm: unknown, extra: Record<string, any> = {}) {
  return {
    streamerbot: { enabled: false },
    bot: { name: "Mascote", triggers: ["!mascote"] },
    moderation: { userCooldownSec: 0, globalCooldownSec: 0, antiSpam: false, maxQueue: 5 },
    tts: { enabled: false },
    voice: { enabled: false },
    search: { enabled: false },
    memory: { enabled: false, notes: false },
    obs: { enabled: false },
    llm,
    ...extra,
  };
}

const twoProfiles = (a: string, b: string) => ({
  activeProfile: "padrao",
  profiles: [
    { id: "padrao", name: "A", baseUrl: a, model: "ma", apiKey: A_KEY },
    { id: "b", name: "B", baseUrl: b, model: "mb", apiKey: B_KEY },
  ],
});

async function startApp(file: Record<string, any>, envKey?: string) {
  const dir = mkdtempSync(join(tmpdir(), "al-r2a-"));
  const path = join(dir, "config.json");
  const port = await freePort();
  writeFileSync(path, JSON.stringify({ ...file, server: { port } }));
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.LLM_API_KEY;
  delete env.TAVILY_API_KEY;
  if (envKey !== undefined) env.LLM_API_KEY = envKey;

  let output = "";
  let child: ReturnType<typeof spawn> | null = null;
  const seen: string[] = []; // every HTTP response body

  async function launch() {
    let now = "";
    child = spawn(process.execPath, [APP_PATH], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    const collect = (chunk: Buffer) => {
      now += chunk;
      output += chunk;
    };
    child.stdout!.on("data", collect);
    child.stderr!.on("data", collect);
    await until(() => now.includes("Painel:") || child!.exitCode !== null, "app no ar", 20_000);
    assert.equal(child.exitCode, null, now);
  }
  async function kill() {
    if (child === null || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, "exit");
    child.kill();
    await exit;
  }

  const get = async (route: string) => {
    const reply = await http(port, "GET", route);
    seen.push(reply.text);
    return reply;
  };
  const post = async (route: string, value: unknown) => {
    const reply = await http(port, "POST", route, JSON.stringify(value));
    seen.push(reply.text);
    return reply;
  };
  const state = async () => (await get("/api/state")).body;
  const count = async (kind: string) => (await state()).log.filter((e: any) => e.kind === kind).length;
  /** Sends a chat message and waits for its outcome in the log. */
  async function say(text: string, kind: "out" | "error" | "drop" = "out") {
    const before = await count(kind);
    assert.equal((await post("/api/test", { user: "Ana", text: `!mascote ${text}` })).status, 202);
    await until(async () => (await count(kind)) > before, `${kind} de "${text}"`);
    return (await state()).log.filter((e: any) => e.kind === kind).at(-1);
  }
  /** What the panel sends on "Salvar": no llm address/model/key unless typed, no live switches. */
  async function panelSave(mutate: (config: any) => void = () => {}) {
    const config = (await get("/api/config")).body.config;
    for (const key of ["baseUrl", "model", "apiKey", "reasoningEffort", "profiles", "activeProfile"]) {
      delete config.llm[key];
    }
    for (const key of ["behavior", "replyInChat", "callByName"]) delete config.bot[key];
    mutate(config);
    return post("/api/config", { config });
  }

  await launch();
  return {
    port,
    get,
    post,
    state,
    say,
    panelSave,
    seen,
    output: () => output,
    file: () => JSON.parse(readFileSync(path, "utf8")),
    text: () => readFileSync(path, "utf8"),
    exited: () => child!.exitCode !== null,
    async restart() {
      await kill();
      await launch();
    },
    async stop() {
      await kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function socket(port: number, query = "") {
  const messages: string[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`);
  ws.on("message", (data) => messages.push(String(data)));
  await once(ws, "open");
  return { ws, messages };
}

// ---------- 1. arquivo antigo ----------

test("arquivo antigo: salvar outra coisa e reiniciar mantém a chave, o comportamento e o perfil padrao", async () => {
  const a = await fakeProvider("A");
  const app = await startApp(baseFile({ baseUrl: a.url, model: "ma", apiKey: A_KEY, temperature: 0.3 }));
  try {
    await app.say("antes");
    const saved = await app.panelSave((c) => (c.moderation.maxQueue = 4));
    assert.deepEqual([saved.status, saved.body.restarting], [200, false], saved.text);
    await app.say("depois de salvar");
    await app.restart();
    await app.say("depois de reiniciar");

    assert.deepEqual(a.calls.map((c) => c.auth), Array(3).fill(`Bearer ${A_KEY}`));
    const bodies = a.calls.map((c) => JSON.parse(c.body));
    assert.deepEqual(bodies.map((b) => [b.model, b.temperature]), Array(3).fill(["ma", 0.3]));
    const llm = app.file().llm;
    assert.equal(llm.activeProfile, "padrao");
    assert.deepEqual(llm.profiles, [{ id: "padrao", name: "Minha IA", baseUrl: a.url, model: "ma", apiKey: A_KEY }]);
    assert.deepEqual([llm.baseUrl, llm.model, llm.apiKey], [undefined, undefined, undefined]);
  } finally {
    await app.stop();
    await a.close();
  }
});

// ---------- 2. isolamento de chaves ----------

test("isolamento: nenhum servidor recebe a chave do outro, em trocas, edições e redirecionamentos", async () => {
  const a = await fakeProvider("A");
  const b = await fakeProvider("B");
  const redirect = await fakeProvider("R", (res, call) => {
    res.writeHead(307, { Location: `${b.url}${call.url.replace("/v1", "")}` }).end();
  });
  const app = await startApp(baseFile(twoProfiles(a.url, b.url)));
  const save = async (id: string, baseUrl: string, model = "m") => {
    const reply = await app.post("/api/llm-profiles/save", { id, name: id, baseUrl, model });
    assert.equal(reply.status, 200, reply.text);
    return reply.body.profiles.find((p: any) => p.id === id).hasKey as boolean;
  };
  const activate = async (id: string) =>
    assert.equal((await app.post("/api/llm-profiles/activate", { id })).status, 200);
  const probe = async (id: string, baseUrl: string) => {
    await app.post("/api/llm-profiles/models", { id, baseUrl });
    await app.post("/api/llm-profiles/test", { id, baseUrl, model: "m" });
  };
  const auths = (server: typeof a) => new Set(server.calls.map((c) => c.auth));
  try {
    await app.say("um");
    await activate("b");
    await app.say("dois");
    await probe("b", b.url);
    await probe("padrao", a.url);
    // o formulário com o endereço do outro provedor não leva chave nenhuma
    const before = a.calls.length;
    await probe("b", a.url);
    assert.deepEqual(a.calls.slice(before).map((c) => c.auth), [undefined, undefined]);

    // só o modelo, ou barra final: mesma chave
    assert.equal(await save("b", b.url, "outro"), true);
    assert.equal(await save("b", `${b.url}/`), true);
    await app.say("três");
    assert.equal(b.calls.at(-1)!.auth, `Bearer ${B_KEY}`);

    // caminho, porta, esquema e host mudados sem chave nova apagam a chave
    assert.equal(await save("b", `${b.url}/outro`), false);
    await app.say("quatro");
    assert.equal(b.calls.at(-1)!.auth, undefined);
    assert.equal(await save("padrao", b.url), false, "porta diferente");
    await activate("padrao");
    await app.say("cinco");
    assert.equal(b.calls.at(-1)!.auth, undefined);

    for (const [from, to] of [
      [a.url, a.url.replace("http://", "https://")],
      [`http://localhost:${a.port}/v1`, `http://LOCALHOST:${a.port}/v1`],
    ]) {
      const typed = { id: "b", name: "b", baseUrl: from, model: "m", apiKey: B_KEY };
      assert.equal((await app.post("/api/llm-profiles/save", typed)).status, 200);
      assert.equal(await save("b", to), false, to);
      assert.equal(app.file().llm.profiles[1].apiKey, "");
    }

    // redirecionamento para outra origem: a chave não acompanha
    const moved = { id: "b", name: "b", baseUrl: redirect.url, model: "m", apiKey: B_KEY };
    assert.equal((await app.post("/api/llm-profiles/save", moved)).status, 200);
    const atB = b.calls.length;
    await activate("b");
    await app.say("seis");
    await probe("b", redirect.url);
    assert.ok(b.calls.length > atB, "o redirecionamento do chat chegou a B");
    assert.deepEqual(b.calls.slice(atB).map((c) => c.auth).filter(Boolean), []);

    assert.ok(!auths(a).has(`Bearer ${B_KEY}`), "A recebeu a chave de B");
    assert.ok(!auths(b).has(`Bearer ${A_KEY}`), "B recebeu a chave de A");
    assert.deepEqual([...auths(redirect)], [`Bearer ${B_KEY}`]);
  } finally {
    await app.stop();
    await a.close();
    await b.close();
    await redirect.close();
  }
});

test("LLM_API_KEY só sai pelo perfil padrao, e deixa de sair quando ele é apagado", async () => {
  const a = await fakeProvider("A");
  const b = await fakeProvider("B");
  const app = await startApp(baseFile(twoProfiles(a.url, b.url)), ENV_KEY);
  try {
    await app.say("um");
    await app.post("/api/llm-profiles/activate", { id: "b" });
    await app.say("dois");
    await app.panelSave();
    await app.say("três");
    for (const id of ["b", undefined]) await app.post("/api/llm-profiles/models", { id, baseUrl: a.url });
    await app.post("/api/llm-profiles/delete", { id: "padrao" });
    await app.say("quatro");
    await app.post("/api/llm-profiles/models", { id: "padrao", baseUrl: a.url });
    await app.restart();
    await app.say("cinco");

    assert.deepEqual(a.calls.map((c) => c.auth), [`Bearer ${ENV_KEY}`, undefined, undefined, undefined]);
    assert.deepEqual([...new Set(b.calls.map((c) => c.auth))], [`Bearer ${B_KEY}`]);
    assert.ok(!app.text().includes(ENV_KEY));
    assert.ok(!app.seen.join("").includes("chave-falsa"));
    assert.ok(!app.output().includes("chave-falsa"));
  } finally {
    await app.stop();
    await a.close();
    await b.close();
  }
});

// ---------- 3. vazamentos ----------

const ECHO: Record<string, (res: ServerResponse, key: string, url: string) => void> = {
  json401: (res, key) => res.writeHead(401).end(JSON.stringify({ error: { message: `bad key ${key}` } })),
  html500: (res, key) => res.writeHead(500).end(`<html><body>${key}</body></html>`),
  html200: (res, key) => res.writeHead(200).end(`<html><body>${key}</body></html>`),
  erro200: (res, key) => res.writeHead(200).end(JSON.stringify({ error: key })),
  modelos: (res, key, url) =>
    url.endsWith("/models")
      ? res.end(JSON.stringify({ data: [{ id: key }, { id: `m-${key}` }, { id: "limpo" }] }))
      : res.writeHead(404).end(JSON.stringify({ error: `model ${key} not found` })),
  texto200: (res, key) => res.writeHead(200).end(key),
};

async function echoRun(modes: string[]) {
  const echo = await fakeProvider("E", (res, call) => {
    const mode = call.url.split("/")[1];
    ECHO[mode](res, (call.auth ?? "").slice("Bearer ".length), call.url);
  });
  const root = echo.url.replace("/v1", "");
  const app = await startApp(
    baseFile({ activeProfile: "padrao", profiles: [{ id: "padrao", name: "A", baseUrl: root, model: "m", apiKey: "" }] }),
  );
  const overlay = await socket(app.port);
  const panel = await socket(app.port, "?client=panel");
  try {
    for (const mode of modes) {
      const form = { id: "padrao", name: "A", baseUrl: `${root}/${mode}`, model: "m", apiKey: A_KEY };
      assert.equal((await app.post("/api/llm-profiles/save", form)).status, 200);
      const models = await app.post("/api/llm-profiles/models", { id: "padrao", baseUrl: form.baseUrl });
      if (mode === "modelos") assert.deepEqual(models.body.models, ["limpo"]);
      await app.post("/api/llm-profiles/test", { id: "padrao", baseUrl: form.baseUrl, model: "m" });
      await app.post("/api/llm-test", {});
      await app.say(mode, "error");
      await app.get("/api/config");
      await app.get("/api/llm-profiles");
      await app.state();
    }
    assert.equal(echo.calls.at(-1)!.auth, `Bearer ${A_KEY}`, "o provedor recebeu a chave e a ecoou");
    return [...app.seen, ...overlay.messages, ...panel.messages, app.output()].join("\n");
  } finally {
    overlay.ws.terminate();
    panel.ws.terminate();
    await app.stop();
    await echo.close();
  }
}

test("chave ecoada pelo provedor em erro JSON, HTML ou nome de modelo não chega ao navegador nem ao console", async () => {
  const all = await echoRun(["json401", "html500", "html200", "erro200", "modelos"]);
  assert.ok(!all.includes("chave-fals"), all.slice(Math.max(0, all.indexOf("chave-fals") - 200)).slice(0, 400));
});

test(
  "chave ecoada como texto puro com status 200 não chega ao navegador",
  { todo: "defeito: a mensagem do JSON.parse cita o começo do corpo em /api/llm-test e no log do chat" },
  async () => {
    const all = await echoRun(["texto200"]);
    assert.ok(!all.includes("chave-fals"), all.slice(Math.max(0, all.indexOf("chave-fals") - 200)).slice(0, 400));
  },
);

// ---------- 4. o estado da live sobrevive ----------

test("salvar e trocar de perfil mantém fila, resposta em andamento, histórico, log, AFK, mudo e o overlay", async () => {
  let release = () => {};
  const a = await fakeProvider("A", (res) => {
    release = () => chatOk(res, "resposta de A");
  });
  const b = await fakeProvider("B");
  const app = await startApp(baseFile(twoProfiles(a.url, b.url)));
  const overlay = await socket(app.port);
  try {
    await app.post("/api/afk", { afk: true });
    await app.post("/api/test", { user: "Ana", text: "!mascote primeira pergunta" });
    await until(() => a.calls.length === 1, "pedido em andamento");
    await app.post("/api/test", { user: "Ana", text: "!mascote segunda pergunta" });
    assert.equal((await app.panelSave((c) => (c.moderation.maxQueue = 4))).status, 200);
    assert.equal((await app.post("/api/llm-profiles/activate", { id: "b" })).status, 200);
    assert.equal(b.calls.length, 0, "a fila espera a resposta em andamento");
    release();
    await until(async () => (await app.state()).log.filter((e: any) => e.kind === "out").length === 2, "duas respostas");

    const log = (await app.state()).log;
    assert.deepEqual(
      log.filter((e: any) => e.kind === "out").map((e: any) => e.text),
      ["resposta de A", "resposta de B"],
    );
    assert.equal(log.filter((e: any) => e.kind === "in").length, 2);
    assert.match(b.calls[0].body, /primeira pergunta/, "o histórico passa para o novo provedor");
    assert.match(b.calls[0].body, /resposta de A/);

    await app.post("/api/mute", { muted: true });
    await app.panelSave((c) => (c.bot.name = "Outro"));
    await app.post("/api/llm-profiles/activate", { id: "padrao" });
    const state = await app.state();
    assert.deepEqual([state.muted, state.afk], [true, true]);
    assert.ok(state.log.length >= log.length);
    await app.say("calado", "drop");
    assert.equal(a.calls.length, 1);
    assert.equal(overlay.ws.readyState, WebSocket.OPEN);
    assert.equal(app.exited(), false);
  } finally {
    overlay.ws.terminate();
    await app.stop();
    await a.close();
    await b.close();
  }
});

// ---------- 5. muitos salvamentos ----------

test("salvamentos ao mesmo tempo não perdem perfil nem chave, e a memória fica igual ao arquivo", async () => {
  const a = await fakeProvider("A");
  const b = await fakeProvider("B");
  const app = await startApp(baseFile(twoProfiles(a.url, b.url)));
  try {
    const jobs: Array<Promise<Reply>> = [];
    for (let i = 0; i < 12; i++) {
      jobs.push(
        app.post("/api/llm-profiles/save", { name: `n${i}`, baseUrl: a.url, model: "m", apiKey: `chave-falsa-${i}` }),
        app.panelSave((c) => (c.moderation.maxInputChars = 100 + i)),
        app.post("/api/live-settings", { behavior: i % 2 ? "acido" : "carinhoso", replyInChat: i % 2 === 0 }),
        app.post("/api/llm-profiles/activate", { id: i % 2 ? "b" : "padrao" }),
      );
    }
    for (const reply of await Promise.all(jobs)) assert.equal(reply.status, 200, reply.text);
    assert.equal((await app.post("/api/llm-profiles/activate", { id: "b" })).status, 200);

    const file = app.file();
    assert.equal(file.llm.profiles.length, 14);
    const keys = new Map(file.llm.profiles.map((p: any) => [p.name, p.apiKey]));
    assert.deepEqual([keys.get("A"), keys.get("B")], [A_KEY, B_KEY]);
    for (let i = 0; i < 12; i++) assert.equal(keys.get(`n${i}`), `chave-falsa-${i}`);

    const memory = (await app.get("/api/config")).body.config;
    for (const section of Object.keys(file)) {
      if (section === "llm") continue;
      const blank = (value: any) => {
        const copy = structuredClone(value);
        for (const key of ["apiKey", "password"]) if (key in copy) copy[key] = "";
        return copy;
      };
      assert.deepEqual(blank(memory[section]), blank(file[section]), section);
    }
    const { profiles, activeProfile, baseUrl, model, apiKey, ...shared } = memory.llm;
    assert.deepEqual(profiles, file.llm.profiles.map((p: any) => ({ ...p, apiKey: "" })));
    assert.deepEqual({ activeProfile, ...shared }, {
      activeProfile: "b",
      timeoutMs: file.llm.timeoutMs,
      maxTokens: file.llm.maxTokens,
      temperature: file.llm.temperature,
    });
    assert.deepEqual([baseUrl, model, apiKey], [b.url, "mb", ""]);
    await app.say("no fim");
    assert.equal(b.calls.at(-1)!.auth, `Bearer ${B_KEY}`);
  } finally {
    await app.stop();
    await a.close();
    await b.close();
  }
});

// ---------- 6. Streamer.bot ----------

async function fakeStreamerbot() {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(wss, "listening");
  const sockets: WebSocket[] = [];
  const actions: string[] = [];
  wss.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("message", (data) => {
      const req = JSON.parse(String(data)) as { id: string; request?: string; args?: { message?: string } };
      if (req.request === "DoAction") actions.push(req.args?.message ?? "");
      ws.send(
        JSON.stringify({ id: req.id, status: "ok", events: {}, info: { instanceId: "f", name: "SB", version: "1" } }),
      );
    });
  });
  const open = () => sockets.filter((ws) => ws.readyState === WebSocket.OPEN);
  return {
    port: (wss.address() as { port: number }).port,
    sockets,
    actions,
    open,
    chat(ws: WebSocket, text: string) {
      ws.send(
        JSON.stringify({
          event: { source: "Twitch", type: "ChatMessage" },
          data: { text, user: { id: "u1", name: "Bia", login: "bia", role: 1 } },
        }),
      );
    },
    async close() {
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((done) => wss.close(() => done()));
    },
  };
}

test("Streamer.bot: salvar não reconecta; mudar porta, host ou desligar deixa só a conexão certa", async () => {
  const llm = await fakeProvider("A");
  const one = await fakeStreamerbot();
  const two = await fakeStreamerbot();
  const app = await startApp(
    baseFile({ baseUrl: llm.url, model: "m" }, { streamerbot: { enabled: true, port: one.port } }),
  );
  const connected = (sb: typeof one, n: number) =>
    until(async () => sb.open().length === n && (await app.state()).streamerbot === "connected", "conexão");
  /** Saves a new connection and, right away, sends chat through the old socket. */
  async function change(old: typeof one, text: string, mutate: (c: any) => void) {
    const stale = old.open();
    assert.equal((await app.panelSave(mutate)).status, 200);
    for (const ws of stale) if (ws.readyState === WebSocket.OPEN) old.chat(ws, `!mascote ${text}`);
  }
  try {
    await connected(one, 1);
    for (let i = 0; i < 10; i++) {
      assert.equal((await app.panelSave((c) => (c.moderation.maxInputChars = 200 + i))).status, 200);
    }
    one.chat(one.open()[0], "!mascote depois de dez");
    await until(() => one.actions.length === 1, "resposta no chat");
    assert.equal(one.sockets.length, 1, "salvar sem mudar a conexão reconectou");

    await change(one, "velha porta", (c) => (c.streamerbot.port = two.port));
    await connected(two, 1);
    await until(() => one.open().length === 0, "conexão antiga fechada");

    await change(two, "velho host", (c) => (c.streamerbot.host = "localhost"));
    await until(() => two.sockets.length === 2, "nova conexão");
    await connected(two, 1);
    two.chat(two.open()[0], "!mascote nova");
    await until(() => two.actions.length === 1, "resposta na conexão nova");

    await change(two, "desligado", (c) => (c.streamerbot.enabled = false));
    await until(() => two.open().length === 0, "desligado sem conexão");
    assert.equal((await app.state()).streamerbot, "disabled");
    await app.say("fim");

    const asked = llm.calls.map((c) => c.body).join("");
    for (const stale of ["velha porta", "velho host", "desligado"]) assert.ok(!asked.includes(stale), stale);
    assert.equal(llm.calls.length, 3);
    assert.equal(one.sockets.length, 1);
    assert.equal(two.sockets.length, 2);
  } finally {
    await app.stop();
    await one.close();
    await two.close();
    await llm.close();
  }
});

test("o cooldown em andamento continua valendo depois de salvar e de trocar de perfil", async () => {
  const a = await fakeProvider("A");
  const b = await fakeProvider("B");
  const sb = await fakeStreamerbot();
  const file = baseFile(twoProfiles(a.url, b.url), { streamerbot: { enabled: true, port: sb.port } });
  file.moderation.userCooldownSec = 600;
  const app = await startApp(file);
  try {
    await until(async () => (await app.state()).streamerbot === "connected", "conexão");
    sb.chat(sb.open()[0], "!mascote um");
    await until(() => sb.actions.length === 1, "resposta no chat");
    await app.panelSave((c) => (c.moderation.maxInputChars = 200));
    await app.post("/api/llm-profiles/activate", { id: "b" });
    sb.chat(sb.open()[0], "!mascote dois");
    await until(async () => (await app.state()).log.some((e: any) => e.kind === "drop"), "segunda mensagem recusada");
    assert.equal(a.calls.length + b.calls.length, 1);
  } finally {
    await app.stop();
    await sb.close();
    await a.close();
    await b.close();
  }
});

// ---------- 8. entrada hostil ----------

test("rotas de perfis: entrada hostil é recusada sem gravar nada nem mandar pedido", async () => {
  const a = await fakeProvider("A");
  const app = await startApp(baseFile(twoProfiles(a.url, a.url)));
  const before = app.text();
  const routes = ["save", "activate", "delete", "models", "test"];
  const form = { name: "C", baseUrl: a.url, model: "m" };
  const raw = (route: string, body: string, headers: Record<string, string> = {}, method = "POST") =>
    http(app.port, method, `/api/llm-profiles/${route}`, body, headers);
  try {
    for (const route of routes) {
      const big = JSON.stringify({ ...form, id: "b", name: "x".repeat(17 * 1024) });
      const cases: Array<[Promise<Reply>, number[], string]> = [
        [raw(route, "{}", { Host: `evil.example:${app.port}` }), [403], "Host"],
        [raw(route, "{}", { Origin: "http://evil.example" }), [403], "Origin"],
        [raw(route, "{}", { Origin: "null" }), [403], "Origin null"],
        [raw(route, "{}", { "Content-Type": "text/plain" }), [415], "Content-Type"],
        [raw(route, big), [413], "corpo grande"],
        [raw(route, big, { "Transfer-Encoding": "chunked" }), [413], "corpo grande sem tamanho"],
        [raw(route, "[]"), [400], "lista"],
        [raw(route, "null"), [400], "null"],
        [raw(route, "{"), [400], "JSON quebrado"],
        [raw(route, "{}", {}, "PUT"), [404], "PUT"],
        [raw(route, "", {}, "GET"), [404], "GET"],
        [raw(route, "{}", {}, "DELETE"), [404], "DELETE"],
      ];
      for (const [pending, status, what] of cases) {
        const reply = await pending;
        assert.ok(status.includes(reply.status), `${route} ${what}: ${reply.status} ${reply.text}`);
      }
    }
    for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      for (const route of ["save", "activate", "delete"]) {
        const reply = await raw(route, JSON.stringify({ ...form, id }));
        assert.equal(reply.status, 404, `${route} ${id} ${reply.text}`);
      }
    }
    for (const id of [["b"], { id: "b" }, 0, null]) {
      for (const route of ["save", "activate", "delete"]) {
        const reply = await raw(route, JSON.stringify({ ...form, id }));
        assert.equal(reply.status, 400, `${route} id ${JSON.stringify(id)} ${reply.text}`);
      }
    }
    for (const baseUrl of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/plain,x",
      "ws://127.0.0.1/v1",
      "http://usuario:senha-falsa@127.0.0.1/v1",
      "http://usuario@127.0.0.1/v1",
      "127.0.0.1:11434/v1",
      ["http://127.0.0.1/v1"],
    ]) {
      for (const route of ["save", "models", "test"]) {
        const reply = await raw(route, JSON.stringify({ ...form, baseUrl }));
        assert.equal(reply.status, 400, `${route} ${baseUrl} ${reply.text}`);
        assert.ok(!reply.text.includes("senha-falsa"));
      }
    }
    for (const name of ["x".repeat(41), "x".repeat(15_000), "   ", "", 5, ["n"]]) {
      assert.equal((await raw("save", JSON.stringify({ ...form, name }))).status, 400, String(name).slice(0, 20));
    }
    assert.equal(app.text(), before);
    assert.equal(a.calls.length, 0);

    // Campos que o contrato não aceita do cliente, e chaves de protótipo no corpo.
    const extra = '{"__proto__":{"apiKey":"injetada"},"constructor":{"x":1},"name":"C","model":"m","baseUrl":';
    const made = await raw("save", `${extra}${JSON.stringify(a.url)},"reasoningEffort":"high"}`);
    assert.equal(made.status, 200, made.text);
    assert.deepEqual(app.file().llm.profiles[2], {
      id: made.body.id,
      name: "C",
      baseUrl: a.url,
      model: "m",
      apiKey: "",
    });
    // O contrato não proíbe caracteres de controle no nome: o arquivo tem de continuar íntegro.
    const name = 'a\n"b\u0000\u2028c';
    assert.equal((await raw("save", JSON.stringify({ ...form, name }))).status, 200);
    assert.equal(app.file().llm.profiles[3].name, name);
    await app.restart();
    assert.equal((await app.get("/api/llm-profiles")).body.profiles[3].name, name);
  } finally {
    await app.stop();
    await a.close();
  }
});

test("/api/config não aceita perfis nem perfil ativo vindos do cliente", async () => {
  const a = await fakeProvider("A");
  const b = await fakeProvider("B");
  const app = await startApp(baseFile(twoProfiles(a.url, a.url)));
  try {
    const saved = await app.panelSave((c) => {
      c.llm.activeProfile = "b";
      c.llm.profiles = [{ id: "padrao", name: "Z", baseUrl: b.url, model: "z", apiKey: "" }];
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(app.file().llm.activeProfile, "padrao");
    assert.equal(app.file().llm.profiles.length, 2);
    await app.say("um");
    assert.equal(a.calls[0].auth, `Bearer ${A_KEY}`);
    assert.equal(b.calls.length, 0);
    // endereço solto do guia: vai para o perfil ativo e a chave antiga não acompanha
    await app.panelSave((c) => (c.llm.baseUrl = b.url));
    await app.say("dois");
    assert.equal(b.calls[0].auth, undefined);
    assert.equal(app.file().llm.profiles[0].apiKey, "");
    assert.equal(app.file().llm.profiles[1].apiKey, B_KEY);
  } finally {
    await app.stop();
    await a.close();
    await b.close();
  }
});

// ---------- 9. conversa espontânea ----------

test("conversa espontânea criada desligada: ligar, desligar, o tick vencer e religar deixa um só", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  let timers: Array<{ fn: () => void; ms: number }> = [];
  const pipeline = createPipeline({
    config,
    llm: { ask: async () => null },
    moderation: createModeration(config.moderation),
    overlay: { broadcast: () => {} },
    reply: async () => {},
    getPersona: () => "p",
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  const set = (enabled: boolean) => {
    config.spontaneous.enabled = enabled;
    pipeline.syncSpontaneous();
  };
  const fire = () => {
    const due = timers;
    timers = [];
    for (const timer of due) timer.fn();
  };
  for (let i = 0; i < 3; i++) {
    set(true);
    set(false);
    set(true);
    assert.deepEqual(timers.map((t) => t.ms), [SPONTANEOUS_TICK_MS]);
    fire();
    assert.equal(timers.length, 1);
    set(false);
    fire();
    assert.equal(timers.length, 0);
  }
});
