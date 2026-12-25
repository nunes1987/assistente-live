import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import WebSocket from "ws";
import { DEFAULT_CONFIG, loadConfigOrDefault, parseConfig, saveConfig } from "./config.ts";
import type { Appearance, Config } from "./config.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, ServerPipeline, StartedServer } from "./server.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const OVERLAY_ROOT = join(REPO_ROOT, "overlay");
const SPRITES_DIR = join(OVERLAY_ROOT, "sprites");
const FONTS_DIR = join(OVERLAY_ROOT, "fonts");

const DEFAULT_APPEARANCE: Appearance = {
  bubbleStyle: "pixel",
  bubbleSide: "direita",
  font: "pixelify",
  fontSize: 20,
  textColor: "#1b1f2a",
  bubbleColor: "#fffdf5",
  borderColor: "#2b3a2e",
  typingSpeed: 30,
  holdSeconds: 4,
  mascotScale: 3,
};

const SPRITE_NAMES = [
  "neutro-0",
  "neutro-1",
  "neutro-2",
  "feliz-0",
  "feliz-1",
  "feliz-2",
  "bravo-0",
  "bravo-1",
  "bravo-2",
  "pensando-0",
  "pensando-1",
  "pensando-2",
  "idle-0",
  "idle-1",
  "idle-2",
  "blink-1",
  "blink-2",
  "blink-3",
];

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  assert.ok(buf.length >= 24, `${path} precisa ter cabeçalho PNG`);
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${path}: assinatura PNG`);
  assert.equal(buf.subarray(12, 16).toString("ascii"), "IHDR", `${path}: chunk IHDR`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function isTtfOrOtf(path: string): boolean {
  const buf = readFileSync(path);
  if (buf.length < 12) return false;
  const magic = buf.subarray(0, 4);
  const hex = magic.toString("hex");
  const ascii = magic.toString("ascii");
  return hex === "00010000" || ascii === "OTTO" || ascii === "true" || ascii === "ttcf";
}

function appearanceWith(overrides: Record<string, unknown>): Config {
  return parseConfig({ appearance: { ...DEFAULT_APPEARANCE, ...overrides } });
}

function invalidAppearance(overrides: Record<string, unknown>, field: string): void {
  assert.throws(
    () => appearanceWith(overrides),
    (err: unknown) => {
      assert.ok(err instanceof Error, `erro esperado para ${field}`);
      assert.match(err.message, /Configuração inválida/);
      assert.ok(
        err.message.includes(`appearance.${field}`),
        `mensagem deve citar appearance.${field}, veio: ${err.message}`,
      );
      return true;
    },
    `valor inválido para appearance.${field} deveria falhar: ${JSON.stringify(overrides)}`,
  );
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

test("assets: os 18 sprites PNG existem, 101x170, e nenhum SVG permanece", () => {
  const files = readdirSync(SPRITES_DIR);
  const svgs = files.filter((f) => f.toLowerCase().endsWith(".svg"));
  assert.deepEqual(svgs, [], "nenhum .svg deve sobrar em overlay/sprites");

  for (const name of SPRITE_NAMES) {
    const file = join(SPRITES_DIR, `${name}.png`);
    assert.ok(existsSync(file), `sprite ausente: ${name}.png`);
    const { width, height } = pngSize(file);
    assert.deepEqual({ width, height }, { width: 101, height: 170 }, `${name}.png deve ser 101x170`);
  }

  const pngs = files.filter((f) => f.toLowerCase().endsWith(".png"));
  assert.equal(pngs.length, SPRITE_NAMES.length, `esperava 18 PNGs em sprites, veio ${pngs.length}`);
});

test("assets: fontes têm magic bytes TTF/OTF e cada família tem licença OFL", () => {
  const files = readdirSync(FONTS_DIR);
  const fontFiles = files.filter((f) => /\.(ttf|otf)$/i.test(f));
  assert.equal(fontFiles.length, 4, `esperava 4 fontes TTF/OTF em overlay/fonts, veio ${fontFiles.join(", ")}`);
  for (const f of fontFiles) {
    const full = join(FONTS_DIR, f);
    assert.ok(readFileSync(full).length > 1000, `${f} é pequeno demais para ser uma fonte`);
    assert.ok(isTtfOrOtf(full), `${f} não tem magic bytes de TTF/OTF (pode ser página HTML)`);
  }

  const licenses = files.filter((f) => /^OFL-.+\.txt$/i.test(f));
  assert.equal(licenses.length, 4, `esperava 4 licenças OFL-*.txt, veio ${licenses.join(", ")}`);
  for (const lic of licenses) {
    const text = readFileSync(join(FONTS_DIR, lic), "utf8");
    assert.match(text, /Open Font License/i, `${lic} deve conter o texto da OFL`);
  }

  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const licenseTokens = licenses.map((lic) => norm(lic));
  const families = ["pixelify", "pressstart", "vt323", "nunito"];
  for (const family of families) {
    assert.ok(
      fontFiles.some((f) => norm(f).includes(family)),
      `fonte da família ${family} ausente`,
    );
    assert.ok(
      licenseTokens.some((t) => t.includes(family)),
      `licença OFL da família ${family} ausente`,
    );
  }
});

// ---------------------------------------------------------------------------
// HTTP helpers / server
// ---------------------------------------------------------------------------

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

function httpRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

const fakePipeline: ServerPipeline = {
  handle: () => {},
  setMuted: () => {},
  setAfk: () => {},
  state: () => ({ muted: false, afk: false, log: [] }),
};

function makeAdmin(configPath: string, state: { savedCalls: number }): ServerAdmin {
  return {
    configured: () => true,
    streamerbotStatus: () => "connected",
    getConfig: () => {
      const loaded = loadConfigOrDefault(configPath);
      return {
        config: { ...loaded.config, llm: { ...loaded.config.llm, apiKey: "" } },
        hasApiKey: false,
        apiKeyFromEnv: false,
        searchKeyFromEnv: false,
        configured: true,
      };
    },
    saveConfig: (input, clearApiKey) => {
      state.savedCalls++;
      const saved = saveConfig(configPath, input, clearApiKey);
      return { panelUrl: `http://127.0.0.1:${saved.server.port}/panel` };
    },
    testLlm: async () => ({ ok: true, text: "Oi!", expression: "feliz" }),
    getPersona: () => "",
    savePersona: () => {},
    onSaved: () => {},
  };
}

interface Harness {
  server: StartedServer;
  port: number;
  cleanup: () => Promise<void>;
}

async function startHarness(
  options: { appearance?: () => Appearance; admin?: ServerAdmin; overlayRoot?: string } = {},
): Promise<Harness> {
  const server = await startServer({
    port: 0,
    pipeline: fakePipeline,
    overlayRoot: options.overlayRoot ?? OVERLAY_ROOT,
    admin: options.admin,
    appearance: options.appearance,
    skinDir: join(tmpdir(), "assistente-sem-skin"), // isola o teste da skin local do usuário
  });
  return {
    server,
    port: server.port,
    cleanup: async () => {
      await server.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Static serving
// ---------------------------------------------------------------------------

test("estático: sprites PNG, fontes e licenças são servidos com o content-type certo", async () => {
  const h = await startHarness();
  try {
    const sprite = await httpRequest(h.port, "/sprites/idle-0.png");
    assert.equal(sprite.status, 200);
    assert.match(String(sprite.headers["content-type"]), /^image\/png\b/);
    const expected = readFileSync(join(SPRITES_DIR, "idle-0.png"));
    assert.ok(sprite.body.equals(expected), "corpo do sprite deve ser o PNG real");

    const font = await httpRequest(h.port, "/fonts/pixelify-sans.ttf");
    assert.equal(font.status, 200);
    assert.match(String(font.headers["content-type"]), /^font\/ttf\b/);
    const fontBytes = readFileSync(join(FONTS_DIR, "pixelify-sans.ttf"));
    assert.ok(font.body.equals(fontBytes), "corpo da fonte deve ser o TTF real");

    const license = await httpRequest(h.port, "/fonts/OFL-PixelifySans.txt");
    assert.equal(license.status, 200);
    assert.match(String(license.headers["content-type"]), /^text\/plain\b/);
    assert.match(license.body.toString("utf8"), /Open Font License/i);
  } finally {
    await h.cleanup();
  }
});

test("estático: .woff2 é servido como font/woff2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-woff2-"));
  mkdirSync(join(dir, "fonts"), { recursive: true });
  writeFileSync(join(dir, "fonts", "x.woff2"), Buffer.from("wOF2fake"));
  const h = await startHarness({ overlayRoot: dir });
  try {
    const res = await httpRequest(h.port, "/fonts/x.woff2");
    assert.equal(res.status, 200);
    assert.match(String(res.headers["content-type"]), /^font\/woff2\b/);
  } finally {
    await h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("estático: travessia de caminho dá 404 e Host errado dá 403", async () => {
  const h = await startHarness();
  try {
    for (const path of [
      "/fonts/../package.json",
      "/fonts/%2e%2e/package.json",
      "/fonts/..%2fpackage.json",
      "/fonts/%2e%2e%2fpackage.json",
      "/sprites/../package.json",
      "/sprites/%2e%2e%2fpackage.json",
    ]) {
      const res = await httpRequest(h.port, path);
      assert.equal(res.status, 404, `${path} deveria dar 404, veio ${res.status}`);
      assert.ok(!res.body.toString("utf8").includes('"name"'), `${path} não pode vazar package.json`);
    }

    const wrongHost = await httpRequest(h.port, "/sprites/idle-0.png", { headers: { Host: "evil.example" } });
    assert.equal(wrongHost.status, 403, "Host errado deve dar 403");
  } finally {
    await h.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Config: appearance
// ---------------------------------------------------------------------------

test("config: appearance ausente usa os padrões do contrato", () => {
  const fromEmpty = parseConfig({});
  assert.deepEqual(fromEmpty.appearance, DEFAULT_APPEARANCE);

  const withOtherSections = parseConfig({ server: { port: 4100 } });
  assert.deepEqual(withOtherSections.appearance, DEFAULT_APPEARANCE);

  assert.deepEqual(structuredClone(DEFAULT_CONFIG).appearance, DEFAULT_APPEARANCE);
});

test("config: enums de bubbleStyle e font aceitam os valores do contrato e rejeitam o resto", () => {
  for (const style of ["pixel", "nuvem", "quadrinho", "minimalista"]) {
    assert.equal(appearanceWith({ bubbleStyle: style }).appearance.bubbleStyle, style);
  }
  for (const font of ["pixelify", "press-start", "vt323", "nunito"]) {
    assert.equal(appearanceWith({ font }).appearance.font, font);
  }
  for (const bad of ["", "retro", "PIXEL", 1, null, true]) {
    invalidAppearance({ bubbleStyle: bad }, "bubbleStyle");
  }
  for (const bad of ["", "pixel", "press start", "Vt323", 2, null]) {
    invalidAppearance({ font: bad }, "font");
  }
});

test("config: cores hex aceitam #rrggbb e rejeitam formatos inválidos", () => {
  assert.equal(appearanceWith({ textColor: "#A1b2C3" }).appearance.textColor, "#A1b2C3");
  assert.equal(appearanceWith({ bubbleColor: "#a1b2c3" }).appearance.bubbleColor, "#a1b2c3");
  assert.equal(appearanceWith({ borderColor: "#000000" }).appearance.borderColor, "#000000");
  assert.equal(appearanceWith({ borderColor: "#FFFFFF" }).appearance.borderColor, "#FFFFFF");

  const badHex = ["#abc", "abc123", "#12345g", "", "#1234567", "#12345", " #123456", "#123456 ", "--1234", 123456];
  for (const field of ["textColor", "bubbleColor", "borderColor"] as const) {
    for (const bad of badHex) {
      invalidAppearance({ [field]: bad }, field);
    }
  }
});

test("config: limites de fontSize, typingSpeed, holdSeconds e mascotScale", () => {
  // fontSize: inteiro 12–48
  assert.equal(appearanceWith({ fontSize: 12 }).appearance.fontSize, 12);
  assert.equal(appearanceWith({ fontSize: 48 }).appearance.fontSize, 48);
  for (const bad of [11, 49, 0, 20.5, "20", null, NaN, Infinity, -12]) invalidAppearance({ fontSize: bad }, "fontSize");

  // typingSpeed: inteiro 5–120
  assert.equal(appearanceWith({ typingSpeed: 5 }).appearance.typingSpeed, 5);
  assert.equal(appearanceWith({ typingSpeed: 120 }).appearance.typingSpeed, 120);
  for (const bad of [4, 121, 0, 30.5, "30", null, NaN]) invalidAppearance({ typingSpeed: bad }, "typingSpeed");

  // holdSeconds: número 1–30
  assert.equal(appearanceWith({ holdSeconds: 1 }).appearance.holdSeconds, 1);
  assert.equal(appearanceWith({ holdSeconds: 30 }).appearance.holdSeconds, 30);
  assert.equal(appearanceWith({ holdSeconds: 2.5 }).appearance.holdSeconds, 2.5);
  for (const bad of [0.99, 30.01, 0, -1, "4", null, NaN, Infinity]) invalidAppearance({ holdSeconds: bad }, "holdSeconds");

  // mascotScale: inteiro 1–6
  assert.equal(appearanceWith({ mascotScale: 1 }).appearance.mascotScale, 1);
  assert.equal(appearanceWith({ mascotScale: 6 }).appearance.mascotScale, 6);
  for (const bad of [0, 7, 3.5, "3", null, NaN, -1]) invalidAppearance({ mascotScale: bad }, "mascotScale");
});

test("config: appearance que não é objeto é rejeitado", () => {
  for (const bad of [[], "pixel", 1, null, true]) {
    assert.throws(
      () => parseConfig({ appearance: bad }),
      (err: unknown) => err instanceof Error && err.message.includes("appearance"),
    );
  }
  const partial = parseConfig({ appearance: { fontSize: 24 } });
  assert.equal(partial.appearance.fontSize, 24);
  assert.equal(partial.appearance.bubbleStyle, "pixel");
});

// ---------------------------------------------------------------------------
// GET/POST /api/config
// ---------------------------------------------------------------------------

test("API: GET /api/config devolve appearance e POST faz round-trip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-visual-"));
  const configPath = join(dir, "config.json");
  const state = { savedCalls: 0 };
  const admin = makeAdmin(configPath, state);
  saveConfig(configPath, structuredClone(DEFAULT_CONFIG), false);
  const h = await startHarness({ admin });
  try {
    const getDefault = await httpRequest(h.port, "/api/config");
    assert.equal(getDefault.status, 200);
    const defaultBody = JSON.parse(getDefault.body.toString("utf8"));
    assert.deepEqual(defaultBody.config.appearance, DEFAULT_APPEARANCE);

    const custom: Appearance = {
      bubbleStyle: "quadrinho",
      bubbleSide: "esquerda",
      font: "vt323",
      fontSize: 34,
      textColor: "#AbCdEf",
      bubbleColor: "#102030",
      borderColor: "#f0f0f0",
      typingSpeed: 77,
      holdSeconds: 12.5,
      mascotScale: 5,
    };
    const base = structuredClone(DEFAULT_CONFIG);
    const post = await httpRequest(h.port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { ...base, appearance: custom } }),
    });
    assert.equal(post.status, 200, post.body.toString("utf8"));
    assert.equal(state.savedCalls, 1);

    const getAfter = await httpRequest(h.port, "/api/config");
    assert.equal(getAfter.status, 200);
    const afterBody = JSON.parse(getAfter.body.toString("utf8"));
    assert.deepEqual(afterBody.config.appearance, custom);

    const onDisk = loadConfigOrDefault(configPath).config;
    assert.deepEqual(onDisk.appearance, custom);

    const invalid = await httpRequest(h.port, "/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { ...base, appearance: { ...custom, fontSize: 49 } } }),
    });
    assert.equal(invalid.status, 400);
    const invalidBody = JSON.parse(invalid.body.toString("utf8"));
    assert.match(String(invalidBody.error), /appearance\.fontSize/);
  } finally {
    await h.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// WebSocket: appearance
// ---------------------------------------------------------------------------

interface WsClient {
  ws: WebSocket;
  next(timeoutMs?: number): Promise<any>;
  close(): Promise<void>;
}

function openWs(port: number): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: any[] = [];
    const waiters: Array<{ resolve: (m: any) => void; reject: (e: Error) => void }> = [];

    ws.on("message", (data) => {
      const msg = JSON.parse(String(data));
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(msg);
      else messages.push(msg);
    });

    ws.once("error", reject);
    ws.once("open", () => {
      resolve({
        ws,
        next: (timeoutMs = 2000) => {
          if (messages.length > 0) return Promise.resolve(messages.shift());
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error("timeout aguardando mensagem WS")), timeoutMs);
            waiters.push({
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
              reject: (e) => {
                clearTimeout(timer);
                rej(e);
              },
            });
          });
        },
        close: async () => {
          if (ws.readyState === WebSocket.CLOSED) return;
          await new Promise<void>((res) => {
            ws.once("close", () => res());
            ws.close();
          });
        },
      });
    });
  });
}

test("WS: primeira mensagem de toda conexão é appearance com os valores atuais", async () => {
  let current: Appearance = {
    bubbleStyle: "nuvem",
    bubbleSide: "direita",
    font: "press-start",
    fontSize: 28,
    textColor: "#112233",
    bubbleColor: "#fefefe",
    borderColor: "#010203",
    typingSpeed: 45,
    holdSeconds: 7,
    mascotScale: 4,
  };
  const h = await startHarness({ appearance: () => current });
  try {
    const c1 = await openWs(h.port);
    try {
      const first = await c1.next();
      assert.deepEqual(first, { type: "appearance", appearance: current });
    } finally {
      await c1.close();
    }

    // Segunda conexão recebe a aparência corrente (não uma cópia congelada).
    current = { ...current, bubbleStyle: "minimalista", fontSize: 15, mascotScale: 2 };
    const c2 = await openWs(h.port);
    try {
      const first = await c2.next();
      assert.deepEqual(first, { type: "appearance", appearance: current });

      // Mensagens normais continuam chegando depois da aparência, sem mudar de formato.
      const textOnly = { type: "say" as const, text: "Oi, tripulação!", expression: "feliz" as const };
      const withAudio = {
        type: "say" as const,
        text: "Com voz",
        expression: "neutro" as const,
        audio: "/audio/11111111-2222-4333-8444-555555555555.mp3",
      };
      h.server.broadcast(textOnly);
      h.server.broadcast(withAudio);
      assert.deepEqual(await c2.next(), textOnly);
      assert.deepEqual(await c2.next(), withAudio);
    } finally {
      await c2.close();
    }
  } finally {
    await h.cleanup();
  }
});

test("WS: sem a opção appearance nenhuma mensagem de aparência é enviada", async () => {
  const h = await startHarness();
  try {
    const c = await openWs(h.port);
    try {
      const say = { type: "say" as const, text: "Olá!", expression: "neutro" as const };
      h.server.broadcast(say);
      const first = await c.next(1000);
      assert.deepEqual(first, say);
      // Nada mais deve chegar sozinho.
      await assert.rejects(() => c.next(150), /timeout/);
    } finally {
      await c.close();
    }
  } finally {
    await h.cleanup();
  }
});

test("overlay: timeout de segurança pausa o áudio atual antes de limpar currentAudio", () => {
  const audios: Array<{ pauseCalls: number; playCalls: number }> = [];
  const timeouts = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;
  let onWsMessage: ((event: { data: string }) => void) | null = null;
  const makeEl = () => ({
    src: "",
    textContent: "",
    hidden: false,
    offsetWidth: 0,
    style: { setProperty: () => {} },
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
    dataset: {} as Record<string, string>,
  });
  const elements = new Map([
    ["mascot", makeEl()],
    ["balloon", makeEl()],
    ["stage", makeEl()],
    ["mic-badge", makeEl()],
  ]);
  class FakeAudio {
    pauseCalls = 0;
    playCalls = 0;
    onplaying: (() => void) | null = null;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onpause: (() => void) | null = null;
    constructor(_src?: string) {
      audios.push(this);
    }
    play() {
      this.playCalls++;
      return Promise.resolve();
    }
    pause() {
      this.pauseCalls++;
    }
  }
  class FakeWebSocket {
    constructor(_url: string) {}
    addEventListener(type: string, fn: (event: { data: string }) => void) {
      if (type === "message") onWsMessage = fn;
    }
    close() {}
  }
  const context = vm.createContext({
    document: { getElementById: (id: string) => elements.get(id) ?? null, documentElement: makeEl() },
    location: { host: "127.0.0.1:3737" },
    Image: class { src = ""; },
    Audio: FakeAudio,
    WebSocket: FakeWebSocket,
    console: { warn: () => {}, error: () => {}, log: () => {} },
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id: number) => {
      timeouts.delete(id);
    },
  });
  const source = stripTypeScriptTypes(readFileSync(join(OVERLAY_ROOT, "src", "overlay.ts"), "utf8"), {
    mode: "strip",
  });
  vm.runInContext(source, context);
  assert.ok(onWsMessage, "overlay deve registrar listener de mensagem no WebSocket");

  const text = "Oi";
  (onWsMessage as (event: { data: string }) => void)({
    data: JSON.stringify({
      type: "say",
      text,
      expression: "neutro",
      audio: "/audio/11111111-2222-4333-8444-555555555555.mp3",
    }),
  });
  assert.equal(audios.length, 1);
  assert.equal(audios[0].playCalls, 1);
  assert.equal(audios[0].pauseCalls, 0);

  const safetyMs = Array.from(text).length * 120 + 5000;
  const safetyEntry = [...timeouts.entries()].find(([, entry]) => entry.ms === safetyMs);
  assert.ok(safetyEntry, `timeout de segurança (${safetyMs}ms) deve estar agendado`);
  timeouts.delete(safetyEntry[0]);
  safetyEntry[1].fn();

  assert.equal(audios[0].pauseCalls, 1, "finishWithHold deve pausar o áudio quando o timeout de segurança dispara");
});
