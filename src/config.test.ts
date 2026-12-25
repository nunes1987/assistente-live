import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configRevision, loadConfig, loadConfigOrDefault, parseConfig, saveConfig, DEFAULT_CONFIG } from "./config.ts";

function withTempConfig(content: string, fn: (path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-"));
  const path = join(dir, "config.json");
  writeFileSync(path, content, "utf8");
  try {
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withoutTavilyKey<T>(fn: () => T): T {
  const previous = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previous;
  }
}

test("missing file gives a clear error mentioning config.example.json", () => {
  const missing = join(tmpdir(), "assistente-live-nao-existe-12345.json");
  assert.throws(
    () => loadConfig(missing),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes("config.example.json"));
      return true;
    },
  );
});

test("invalid port is rejected naming the field", () => {
  withTempConfig(JSON.stringify({ server: { port: 70000 } }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("server.port"),
    );
  });
});

test("defaults are merged with partial file", () => {
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.equal(cfg.server.port, 4000);
    assert.equal(cfg.bot.name, "Mascote");
    assert.equal(cfg.llm.model, "qwen3:4b");
  });
});

test("env LLM_API_KEY overrides file key and is not leaked in errors", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-key";
    withTempConfig(JSON.stringify({ llm: { apiKey: "file-key" } }), (path) => {
      assert.equal(loadConfig(path).llm.apiKey, "env-key");
    });
    delete process.env.LLM_API_KEY;
    withTempConfig(JSON.stringify({ llm: { apiKey: "file-key" } }), (path) => {
      assert.equal(loadConfig(path).llm.apiKey, "file-key");
    });
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

function withTempDir(fn: (dir: string, path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "assistente-live-"));
  try {
    fn(dir, join(dir, "config.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("tts section defaults when the file lacks it", () => {
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.deepEqual(cfg.tts, { enabled: true, preset: "francisca-mascote" });
  });
});

test("unknown tts preset is rejected naming tts.preset", () => {
  withTempConfig(JSON.stringify({ tts: { preset: "voz-inexistente" } }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) =>
        err instanceof Error && err.message.includes("tts.preset") && /inválid/i.test(err.message),
    );
  });
});

test("non-boolean tts.enabled is rejected", () => {
  withTempConfig(JSON.stringify({ tts: { enabled: "sim" } }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("tts.enabled"),
    );
  });
});

test("parseConfig merges over defaults and does not apply env", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-key";
    const cfg = parseConfig({ server: { port: 4100 } });
    assert.equal(cfg.server.port, 4100);
    assert.equal(cfg.bot.name, DEFAULT_CONFIG.bot.name);
    assert.equal(cfg.llm.apiKey, "");
    assert.equal(cfg.streamerbot.replyActions.twitch, DEFAULT_CONFIG.streamerbot.replyActions.twitch);
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("parseConfig rejects non-object and defaults are not shared between calls", () => {
  assert.throws(() => parseConfig([]), /Configuração inválida/);
  const first = parseConfig({});
  first.bot.triggers.push("!x");
  const second = parseConfig({});
  assert.deepEqual(second.bot.triggers, DEFAULT_CONFIG.bot.triggers);
});

test("loadConfigOrDefault returns defaults with configured false when file is missing", () => {
  const missing = join(tmpdir(), "assistente-live-sem-config-99999.json");
  const previous = process.env.LLM_API_KEY;
  try {
    delete process.env.LLM_API_KEY;
    const result = loadConfigOrDefault(missing);
    assert.equal(result.configured, false);
    assert.equal(result.config.server.port, DEFAULT_CONFIG.server.port);
    const clone = result.config;
    clone.bot.triggers.push("!x");
    assert.notEqual(DEFAULT_CONFIG.bot.triggers.length, clone.bot.triggers.length);
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("loadConfigOrDefault applies env key to defaults and marks existing file configured", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-key";
    const missing = join(tmpdir(), "assistente-live-sem-config-99998.json");
    assert.equal(loadConfigOrDefault(missing).config.llm.apiKey, "env-key");
    process.env.LLM_API_KEY = "";
    withTempConfig(JSON.stringify({ server: { port: 4001 } }), (path) => {
      const result = loadConfigOrDefault(path);
      assert.equal(result.configured, true);
      assert.equal(result.config.server.port, 4001);
    });
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("loadConfigOrDefault still throws on malformed file", () => {
  withTempConfig("{oops", (path) => {
    assert.throws(() => loadConfigOrDefault(path), /JSON malformado/);
  });
});

test("saveConfig keeps the current file key when input key is empty or missing", () => {
  withTempDir((_dir, path) => {
    writeFileSync(path, JSON.stringify({ llm: { apiKey: "old-key" } }), "utf8");
    const saved = saveConfig(path, { server: { port: 4002 }, llm: { apiKey: "" } }, false);
    assert.equal(saved.llm.apiKey, "old-key");
    assert.equal(saved.server.port, 4002);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.profiles[0].apiKey, "old-key");

    const savedMissing = saveConfig(path, { server: { port: 4003 } }, false);
    assert.equal(savedMissing.llm.apiKey, "old-key");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.profiles[0].apiKey, "old-key");
  });
});

test("saveConfig replaces the key when a new one is given and clears it with the flag", () => {
  withTempDir((_dir, path) => {
    writeFileSync(path, JSON.stringify({ llm: { apiKey: "old-key" } }), "utf8");
    const replaced = saveConfig(path, { llm: { apiKey: "new-key" } }, false);
    assert.equal(replaced.llm.apiKey, "new-key");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.profiles[0].apiKey, "new-key");

    const cleared = saveConfig(path, { llm: { apiKey: "new-key" } }, true);
    assert.equal(cleared.llm.apiKey, "");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).llm.profiles[0].apiKey, "");
  });
});

test("saveConfig writes 2-space JSON without BOM and leaves no tmp file", () => {
  withTempDir((_dir, path) => {
    const saved = saveConfig(path, { server: { port: 4010 } }, false);
    const bytes = readFileSync(path);
    assert.notEqual(bytes[0], 0xef, "arquivo não deve começar com BOM");
    const text = bytes.toString("utf8");
    assert.equal(text, JSON.stringify(JSON.parse(text), null, 2) + "\n");
    assert.equal(JSON.parse(text).server.port, saved.server.port);
    assert.equal(existsSync(path + ".tmp"), false);
  });
});

test("saveConfig writes to a missing file and returns parsed defaults", () => {
  withTempDir((_dir, path) => {
    const saved = saveConfig(path, {}, false);
    assert.equal(saved.llm.apiKey, "");
    assert.equal(saved.server.port, DEFAULT_CONFIG.server.port);
    assert.ok(existsSync(path));
  });
});

test("saveConfig rejects an invalid port leaving the existing file byte-equal", () => {
  withTempDir((_dir, path) => {
    const original = JSON.stringify({ server: { port: 4005 } });
    writeFileSync(path, original, "utf8");
    assert.throws(
      () => saveConfig(path, { server: { port: 70000 } }, true),
      (err: unknown) => err instanceof Error && err.message.includes("server.port"),
    );
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(existsSync(path + ".tmp"), false);
  });
});

test("appearance section defaults when the file lacks it", () => {
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.deepEqual(cfg.appearance, {
      bubbleStyle: "pixel",
      font: "pixelify",
      fontSize: 20,
      textColor: "#1b1f2a",
      bubbleColor: "#fffdf5",
      borderColor: "#2b3a2e",
      typingSpeed: 30,
      holdSeconds: 4,
      mascotScale: 3,
      bubbleSide: "direita",
    });
  });
});

test("appearance bubbleSide accepts direita/esquerda and rejects the rest naming the field", () => {
  assert.equal(parseConfig({}).appearance.bubbleSide, "direita");
  assert.equal(parseConfig({ appearance: { bubbleSide: "direita" } }).appearance.bubbleSide, "direita");
  assert.equal(parseConfig({ appearance: { bubbleSide: "esquerda" } }).appearance.bubbleSide, "esquerda");
  for (const bad of ["left", "", 5, null, "ESQUERDA"]) {
    withTempConfig(JSON.stringify({ appearance: { bubbleSide: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("appearance.bubbleSide"),
      );
    });
  }
});

test("appearance enums reject unknown values naming the field", () => {
  for (const value of ["x", "PIXEL", 1, null]) {
    withTempConfig(JSON.stringify({ appearance: { bubbleStyle: value } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("appearance.bubbleStyle"),
      );
    });
    withTempConfig(JSON.stringify({ appearance: { font: value } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("appearance.font"),
      );
    });
  }
  for (const bubbleStyle of ["pixel", "nuvem", "quadrinho", "minimalista"]) {
    assert.equal(parseConfig({ appearance: { bubbleStyle } }).appearance.bubbleStyle, bubbleStyle);
  }
  for (const font of ["pixelify", "press-start", "vt323", "nunito"]) {
    assert.equal(parseConfig({ appearance: { font } }).appearance.font, font);
  }
});

test("appearance colors accept #rrggbb and reject other formats naming the field", () => {
  for (const field of ["textColor", "bubbleColor", "borderColor"]) {
    for (const good of ["#A1b2C3", "#000000", "#ffffff"]) {
      assert.equal(parseConfig({ appearance: { [field]: good } }).appearance[field as "textColor"], good);
    }
    for (const bad of ["#abc", "red", "#12345g", "#1234567", "123456", 123456]) {
      withTempConfig(JSON.stringify({ appearance: { [field]: bad } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => err instanceof Error && err.message.includes(`appearance.${field}`),
        );
      });
    }
  }
});

test("appearance numeric ranges reject out-of-range and non-integers naming the field", () => {
  const cases: Array<[string, unknown[]]> = [
    ["fontSize", [11, 49, 20.5, "20"]],
    ["typingSpeed", [4, 121, 30.5, "30"]],
    ["holdSeconds", [0.5, 31, "4"]],
    ["mascotScale", [0, 7, 2.5, "3"]],
  ];
  for (const [field, bads] of cases) {
    for (const bad of bads) {
      withTempConfig(JSON.stringify({ appearance: { [field]: bad } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => err instanceof Error && err.message.includes(`appearance.${field}`),
        );
      });
    }
  }
  assert.equal(parseConfig({ appearance: { fontSize: 12, typingSpeed: 5, holdSeconds: 1, mascotScale: 1 } }).appearance.fontSize, 12);
  assert.equal(parseConfig({ appearance: { fontSize: 48, typingSpeed: 120, holdSeconds: 30, mascotScale: 6 } }).appearance.mascotScale, 6);
  assert.equal(parseConfig({ appearance: { holdSeconds: 1.5 } }).appearance.holdSeconds, 1.5);
});

test("legacy bot.personality is ignored on load and disappears on the next save", () => {
  withTempDir((dir, path) => {
    const legacy = JSON.stringify({ server: { port: 4005 }, bot: { personality: "legado", name: "Mascote" } });
    writeFileSync(path, legacy, "utf8");
    const cfg = loadConfig(path);
    assert.equal("personality" in cfg.bot, false);
    assert.equal(cfg.bot.name, "Mascote");
    saveConfig(path, { server: { port: 4006 }, bot: { personality: "legado" } }, false);
    const text = readFileSync(path, "utf8");
    assert.equal(text.includes("personality"), false);
    assert.equal(text.includes("legado"), false);
    assert.equal(JSON.parse(text).server.port, 4006);
    assert.equal(existsSync(join(dir, "config.json.tmp")), false);
  });
});

test("voice section defaults when the file lacks it", () => {
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.deepEqual(cfg.voice, {
      enabled: true,
      listenAction: "Mascote: Ouvir",
      clipAction: "Mascote: Clipe",
      timeoutActions: {
        twitch: "Mascote: Timeout Twitch",
        youtube: "Mascote: Timeout YouTube",
        kick: "Mascote: Timeout Kick",
      },
      timeoutSeconds: 600,
      scenes: [],
      sources: [],
    });
  });
});

test("old config without voice lists and alerts loads and drops legacy OBS action keys on save", () => {
  withTempDir((_dir, path) => {
    writeFileSync(
      path,
      JSON.stringify({
        server: { port: 4009 },
        voice: {
          sceneAction: "Mascote: Trocar Cena",
          sourceAction: "Mascote: Mutar Fonte",
          replayAction: "Mascote: Salvar Replay",
        },
      }),
      "utf8",
    );
    const cfg = loadConfig(path);
    assert.equal("sceneAction" in cfg.voice, false);
    assert.equal("sourceAction" in cfg.voice, false);
    assert.equal("replayAction" in cfg.voice, false);
    assert.deepEqual(cfg.voice.scenes, []);
    assert.deepEqual(cfg.voice.sources, []);
    assert.deepEqual(cfg.alerts, { enabled: true, follows: true, minBits: 100 });
    const saved = saveConfig(path, { server: { port: 4011 } }, false);
    assert.deepEqual(saved.alerts, { enabled: true, follows: true, minBits: 100 });
    assert.deepEqual(saved.voice.scenes, []);
    const onDisk = JSON.parse(readFileSync(path, "utf8"));
    assert.equal("sceneAction" in onDisk.voice, false);
    assert.equal("sourceAction" in onDisk.voice, false);
    assert.equal("replayAction" in onDisk.voice, false);
    assert.deepEqual(onDisk.alerts, { enabled: true, follows: true, minBits: 100 });
  });
});

test("voice scene/source lists trim items, drop empties and reject long items or too many items naming the field", () => {
  const cfg = parseConfig({ voice: { scenes: ["  Just Chatting  ", "", "   ", "Gameplay"], sources: ["Mic"] } });
  assert.deepEqual(cfg.voice.scenes, ["Just Chatting", "Gameplay"]);
  assert.deepEqual(cfg.voice.sources, ["Mic"]);
  assert.deepEqual(parseConfig({ voice: { scenes: ["a".repeat(100)] } }).voice.scenes, ["a".repeat(100)]);
  assert.equal(parseConfig({ voice: { scenes: Array.from({ length: 30 }, (_, i) => `cena ${i}`) } }).voice.scenes.length, 30);
  for (const field of ["scenes", "sources"]) {
    withTempConfig(JSON.stringify({ voice: { [field]: ["a".repeat(101)] } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes(`voice.${field}`),
      );
    });
    withTempConfig(JSON.stringify({ voice: { [field]: Array.from({ length: 31 }, (_, i) => `item ${i}`) } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes(`voice.${field}`),
      );
    });
    withTempConfig(JSON.stringify({ voice: { [field]: "Mic" } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes(`voice.${field}`),
      );
    });
  }
});

test("legacy voice scene/source/replay action names are ignored and dropped", () => {
  for (const field of ["sceneAction", "sourceAction", "replayAction"]) {
    for (const old of ["Mascote: Antigo", "", null]) {
      withTempConfig(JSON.stringify({ voice: { [field]: old } }), (path) => {
        const cfg = loadConfig(path);
        assert.equal(field in cfg.voice, false);
      });
    }
  }
});

test("alerts section defaults, validates fields and drops unknown fields on save", () => {
  assert.deepEqual(parseConfig({}).alerts, { enabled: true, follows: true, minBits: 100 });
  assert.equal(parseConfig({ alerts: { minBits: 1 } }).alerts.minBits, 1);
  assert.equal(parseConfig({ alerts: { minBits: 1000000 } }).alerts.minBits, 1000000);
  assert.equal(parseConfig({ alerts: { enabled: false, follows: false } }).alerts.follows, false);
  for (const bad of [0, -1, 1000001, 1.5, "100", null]) {
    withTempConfig(JSON.stringify({ alerts: { minBits: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("alerts.minBits"),
      );
    });
  }
  for (const field of ["enabled", "follows"]) {
    for (const bad of ["sim", 1, null]) {
      withTempConfig(JSON.stringify({ alerts: { [field]: bad } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => err instanceof Error && err.message.includes(`alerts.${field}`),
        );
      });
    }
  }
  withTempDir((_dir, path) => {
    const saved = saveConfig(path, { alerts: { enabled: false, minBits: 250, extra: "x" } }, false);
    assert.deepEqual(saved.alerts, { enabled: false, follows: true, minBits: 250 });
    const onDisk = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(onDisk.alerts, { enabled: false, follows: true, minBits: 250 });
    assert.equal("extra" in onDisk.alerts, false);
  });
});

test("voice.timeoutSeconds accepts 1 and 1209600 and rejects 0, 1209601, 1.5 and strings naming the field", () => {
  assert.equal(parseConfig({ voice: { timeoutSeconds: 1 } }).voice.timeoutSeconds, 1);
  assert.equal(parseConfig({ voice: { timeoutSeconds: 1209600 } }).voice.timeoutSeconds, 1209600);
  for (const bad of [0, -5, 1209601, 1.5, "600", null]) {
    withTempConfig(JSON.stringify({ voice: { timeoutSeconds: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes("voice.timeoutSeconds") &&
          /inválid/i.test(err.message),
      );
    });
  }
});

test("voice action names must be non-empty and enabled must be boolean naming the field", () => {
  for (const field of ["listenAction", "clipAction"]) {
    for (const bad of ["", "   ", 5, null]) {
      withTempConfig(JSON.stringify({ voice: { [field]: bad } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => err instanceof Error && err.message.includes(`voice.${field}`),
        );
      });
    }
  }
  for (const platform of ["twitch", "youtube", "kick"]) {
    for (const bad of ["", "  ", 5, null]) {
      withTempConfig(JSON.stringify({ voice: { timeoutActions: { [platform]: bad } } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => err instanceof Error && err.message.includes(`voice.timeoutActions.${platform}`),
        );
      });
    }
  }
  for (const bad of ["sim", 1, null]) {
    withTempConfig(JSON.stringify({ voice: { enabled: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("voice.enabled"),
      );
    });
  }
  const custom = parseConfig({
    voice: {
      enabled: false,
      listenAction: "Ouvir",
      clipAction: "Clipe",
      timeoutActions: { twitch: "T1", youtube: "T2", kick: "T3" },
      timeoutSeconds: 300,
    },
  });
  assert.equal(custom.voice.enabled, false);
  assert.equal(custom.voice.timeoutActions.kick, "T3");
  assert.equal(custom.voice.timeoutSeconds, 300);
});

test("voice section rejects non-object and merges partial timeoutActions over defaults", () => {
  withTempConfig(JSON.stringify({ voice: "sim" }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("voice"),
    );
  });
  const partial = parseConfig({ voice: { timeoutActions: { twitch: "Só Twitch" } } });
  assert.deepEqual(partial.voice.timeoutActions, {
    twitch: "Só Twitch",
    youtube: "Mascote: Timeout YouTube",
    kick: "Mascote: Timeout Kick",
  });
});

test("saveConfig never writes the env key to the file", () => {
  const previous = process.env.LLM_API_KEY;
  try {
    process.env.LLM_API_KEY = "env-secret-key";
    withTempDir((_dir, path) => {
      const saved = saveConfig(path, {}, false);
      assert.equal(saved.llm.apiKey, "");
      assert.ok(!readFileSync(path, "utf8").includes("env-secret-key"));
    });
  } finally {
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
  }
});

test("search section defaults when the file lacks it", () => {
  withoutTavilyKey(() => {
    withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
      const cfg = loadConfig(path);
      assert.deepEqual(cfg.search, { enabled: true, cooldownSeconds: 30, apiKey: "" });
    });
  });
});

test("search.enabled must be boolean and search.cooldownSeconds an integer from 5 to 600 naming the field", () => {
  for (const bad of ["sim", 1, null]) {
    withTempConfig(JSON.stringify({ search: { enabled: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("search.enabled"),
      );
    });
  }
  assert.equal(parseConfig({ search: { cooldownSeconds: 5 } }).search.cooldownSeconds, 5);
  assert.equal(parseConfig({ search: { cooldownSeconds: 600 } }).search.cooldownSeconds, 600);
  assert.equal(parseConfig({ search: { enabled: false } }).search.enabled, false);
  for (const bad of [4, 601, 30.5, "30", null]) {
    withTempConfig(JSON.stringify({ search: { cooldownSeconds: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("search.cooldownSeconds"),
      );
    });
  }
});

test("saveConfig accepts an old config without search and fills the defaults", () => {
  withoutTavilyKey(() => {
    withTempDir((dir, path) => {
      const old = JSON.stringify({ server: { port: 4007 }, llm: { apiKey: "old-key" } });
      writeFileSync(path, old, "utf8");
      assert.deepEqual(loadConfig(path).search, { enabled: true, cooldownSeconds: 30, apiKey: "" });
      const saved = saveConfig(path, { server: { port: 4008 } }, false);
      assert.deepEqual(saved.search, { enabled: true, cooldownSeconds: 30, apiKey: "" });
      const text = readFileSync(path, "utf8");
      assert.equal(JSON.parse(text).search.cooldownSeconds, 30);
      assert.equal(JSON.parse(text).llm.profiles[0].apiKey, "old-key");
      assert.equal(existsSync(join(dir, "config.json.tmp")), false);
    });
  });
});

test("moderation.antiSpam defaults to true and rejects non-boolean naming the field", () => {
  assert.equal(parseConfig({}).moderation.antiSpam, true);
  assert.equal(parseConfig({ moderation: { antiSpam: false } }).moderation.antiSpam, false);
  for (const bad of ["sim", 1, null]) {
    withTempConfig(JSON.stringify({ moderation: { antiSpam: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("moderation.antiSpam"),
      );
    });
  }
  withTempDir((_dir, path) => {
    writeFileSync(path, JSON.stringify({ server: { port: 4012 } }), "utf8");
    assert.equal(loadConfig(path).moderation.antiSpam, true);
    const saved = saveConfig(path, { moderation: { antiSpam: false } }, false);
    assert.equal(saved.moderation.antiSpam, false);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).moderation.antiSpam, false);
  });
});

test("memory section defaults when the file lacks it, including old configs", () => {
  assert.deepEqual(parseConfig({}).memory, { enabled: true, notes: true });
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    const cfg = loadConfig(path);
    assert.deepEqual(cfg.memory, { enabled: true, notes: true });
  });
});

test("memory.enabled and memory.notes must be boolean naming the field", () => {
  assert.equal(parseConfig({ memory: { enabled: false, notes: false } }).memory.enabled, false);
  assert.equal(parseConfig({ memory: { enabled: false, notes: false } }).memory.notes, false);
  for (const field of ["enabled", "notes"]) {
    for (const bad of ["sim", 1, null]) {
      withTempConfig(JSON.stringify({ memory: { [field]: bad } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => err instanceof Error && err.message.includes(`memory.${field}`),
        );
      });
    }
  }
  withTempConfig(JSON.stringify({ memory: "sim" }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("memory"),
    );
  });
});

test("old config saves memory defaults and drops unknown memory fields", () => {
  withTempDir((dir, path) => {
    writeFileSync(path, JSON.stringify({ server: { port: 4013 } }), "utf8");
    assert.deepEqual(loadConfig(path).memory, { enabled: true, notes: true });
    const saved = saveConfig(path, { memory: { enabled: false, extra: "x" } }, false);
    assert.deepEqual(saved.memory, { enabled: false, notes: true });
    const onDisk = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(onDisk.memory, { enabled: false, notes: true });
    assert.equal("extra" in onDisk.memory, false);
    assert.equal(existsSync(join(dir, "config.json.tmp")), false);
  });
});

test("spontaneous section defaults to off with 5 minutes, including old configs", () => {
  assert.deepEqual(parseConfig({}).spontaneous, { enabled: false, intervalMinutes: 5 });
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    assert.deepEqual(loadConfig(path).spontaneous, { enabled: false, intervalMinutes: 5 });
  });
});

test("spontaneous.intervalMinutes accepts 1 to 60 and rejects out-of-range naming the field", () => {
  assert.equal(parseConfig({ spontaneous: { intervalMinutes: 1 } }).spontaneous.intervalMinutes, 1);
  assert.equal(parseConfig({ spontaneous: { intervalMinutes: 60 } }).spontaneous.intervalMinutes, 60);
  assert.equal(parseConfig({ spontaneous: { enabled: true } }).spontaneous.enabled, true);
  for (const bad of [0, -1, 61, 5.5, "5", null]) {
    withTempConfig(JSON.stringify({ spontaneous: { intervalMinutes: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes("spontaneous.intervalMinutes") &&
          /inválid/i.test(err.message),
      );
    });
  }
  for (const bad of ["sim", 1, null]) {
    withTempConfig(JSON.stringify({ spontaneous: { enabled: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("spontaneous.enabled"),
      );
    });
  }
  withTempConfig(JSON.stringify({ spontaneous: "sim" }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("spontaneous"),
    );
  });
});

test("old config saves spontaneous defaults and drops unknown spontaneous fields", () => {
  withTempDir((dir, path) => {
    writeFileSync(path, JSON.stringify({ server: { port: 4014 } }), "utf8");
    assert.deepEqual(loadConfig(path).spontaneous, { enabled: false, intervalMinutes: 5 });
    const saved = saveConfig(path, { spontaneous: { enabled: true, intervalMinutes: 10, extra: "x" } }, false);
    assert.deepEqual(saved.spontaneous, { enabled: true, intervalMinutes: 10 });
    const onDisk = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(onDisk.spontaneous, { enabled: true, intervalMinutes: 10 });
    assert.equal("extra" in onDisk.spontaneous, false);
    assert.equal(existsSync(join(dir, "config.json.tmp")), false);
  });
});

test("search.apiKey: save, keep when empty, clear with clearSearchKey, trim and drop unknown fields", () => {
  const previous = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  try {
    withTempDir((dir, path) => {
      writeFileSync(path, JSON.stringify({ server: { port: 4009 } }), "utf8");
      const saved = saveConfig(
        path,
        { search: { enabled: true, cooldownSeconds: 45, apiKey: "  tvly-FAKE-CONFIG-KEY  ", extra: "x" } },
        false,
      );
      assert.deepEqual(saved.search, { enabled: true, cooldownSeconds: 45, apiKey: "tvly-FAKE-CONFIG-KEY" });
      const onDisk = JSON.parse(readFileSync(path, "utf8"));
      assert.deepEqual(onDisk.search, { enabled: true, cooldownSeconds: 45, apiKey: "tvly-FAKE-CONFIG-KEY" });
      assert.equal("extra" in onDisk.search, false);
      assert.equal(existsSync(join(dir, "config.json.tmp")), false);

      const kept = saveConfig(path, { search: { enabled: false, cooldownSeconds: 60, apiKey: "" } }, false);
      assert.equal(kept.search.apiKey, "tvly-FAKE-CONFIG-KEY");
      const keptAbsent = saveConfig(path, { search: { enabled: true, cooldownSeconds: 30 } }, false);
      assert.equal(keptAbsent.search.apiKey, "tvly-FAKE-CONFIG-KEY");
      const keptSpaces = saveConfig(path, { search: { apiKey: "   " } }, false);
      assert.equal(keptSpaces.search.apiKey, "tvly-FAKE-CONFIG-KEY");

      const replaced = saveConfig(path, { search: { apiKey: "tvly-FAKE-NEW-KEY" } }, false);
      assert.equal(replaced.search.apiKey, "tvly-FAKE-NEW-KEY");

      const cleared = saveConfig(path, { search: { apiKey: "tvly-FAKE-IGNORED" } }, false, false, true);
      assert.equal(cleared.search.apiKey, "");
      assert.equal(JSON.parse(readFileSync(path, "utf8")).search.apiKey, "");
    });
  } finally {
    if (previous === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previous;
  }
});

test("TAVILY_API_KEY wins over the saved file key and is never written to disk", () => {
  const previous = process.env.TAVILY_API_KEY;
  try {
    process.env.TAVILY_API_KEY = "tvly-FAKE-ENV-KEY";
    withTempConfig(JSON.stringify({ search: { apiKey: "tvly-FAKE-FILE-KEY" } }), (path) => {
      assert.equal(loadConfig(path).search.apiKey, "tvly-FAKE-ENV-KEY");
      assert.equal(
        parseConfig({ search: { apiKey: "tvly-FAKE-FILE-KEY" } }).search.apiKey,
        "tvly-FAKE-FILE-KEY",
      );
    });
    withTempDir((_dir, path) => {
      const saved = saveConfig(path, { search: { enabled: true, cooldownSeconds: 45 } }, false);
      assert.equal(saved.search.apiKey, "");
      assert.equal(readFileSync(path, "utf8").includes("tvly-FAKE-ENV-KEY"), false);
    });
    delete process.env.TAVILY_API_KEY;
    withTempConfig(JSON.stringify({ search: { apiKey: "tvly-FAKE-FILE-KEY" } }), (path) => {
      assert.equal(loadConfig(path).search.apiKey, "tvly-FAKE-FILE-KEY");
    });
  } finally {
    if (previous === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = previous;
  }
});

test("search.apiKey rejects non-string, spaces inside and more than 200 chars naming the field without echoing the value", () => {
  withoutTavilyKey(() => {
    for (const bad of [123, null, "tvly-FAKE COM ESPACO", "tvly-FAKE\tTAB", "t".repeat(201)]) {
      withTempConfig(JSON.stringify({ search: { apiKey: bad } }), (path) => {
        assert.throws(
          () => loadConfig(path),
          (err: unknown) => {
            assert.ok(err instanceof Error);
            assert.ok(err.message.includes("search.apiKey"));
            assert.equal(err.message.includes("tvly-FAKE"), false, "erro não pode ecoar a chave");
            return true;
          },
        );
      });
    }
    assert.equal(parseConfig({ search: { apiKey: "  tvly-FAKE-OK  " } }).search.apiKey, "tvly-FAKE-OK");
    assert.equal(parseConfig({ search: { apiKey: "   " } }).search.apiKey, "");
    assert.equal(parseConfig({ search: { apiKey: "t".repeat(200) } }).search.apiKey.length, 200);
  });
});

test("obs section defaults to off with localhost:4455, including old configs", () => {
  assert.deepEqual(parseConfig({}).obs, { enabled: false, host: "127.0.0.1", port: 4455, password: "" });
  withTempConfig(JSON.stringify({ server: { port: 4000 } }), (path) => {
    assert.deepEqual(loadConfig(path).obs, { enabled: false, host: "127.0.0.1", port: 4455, password: "" });
  });
});

test("obs.port and obs.host reject invalid values naming the field", () => {
  assert.equal(parseConfig({ obs: { port: 1 } }).obs.port, 1);
  assert.equal(parseConfig({ obs: { port: 65535 } }).obs.port, 65535);
  assert.equal(parseConfig({ obs: { password: "segredo" } }).obs.password, "segredo");
  for (const bad of [0, 70000, 4455.5, "4455", null]) {
    withTempConfig(JSON.stringify({ obs: { port: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("obs.port") && /inválid/i.test(err.message),
      );
    });
  }
  for (const bad of ["", "   ", 1, null]) {
    withTempConfig(JSON.stringify({ obs: { host: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("obs.host"),
      );
    });
  }
  for (const bad of ["sim", 1, null]) {
    withTempConfig(JSON.stringify({ obs: { enabled: bad } }), (path) => {
      assert.throws(
        () => loadConfig(path),
        (err: unknown) => err instanceof Error && err.message.includes("obs.enabled"),
      );
    });
  }
  withTempConfig(JSON.stringify({ obs: "sim" }), (path) => {
    assert.throws(
      () => loadConfig(path),
      (err: unknown) => err instanceof Error && err.message.includes("obs"),
    );
  });
});

test("old config saves obs defaults and drops unknown obs fields", () => {
  withTempDir((dir, path) => {
    writeFileSync(path, JSON.stringify({ server: { port: 4015 } }), "utf8");
    assert.deepEqual(loadConfig(path).obs, { enabled: false, host: "127.0.0.1", port: 4455, password: "" });
    const saved = saveConfig(
      path,
      { obs: { enabled: true, host: "obs.local", port: 4460, password: "segredo-obs", extra: "x" } },
      false,
    );
    assert.deepEqual(saved.obs, { enabled: true, host: "obs.local", port: 4460, password: "segredo-obs" });
    const onDisk = JSON.parse(readFileSync(path, "utf8"));
    assert.deepEqual(onDisk.obs, { enabled: true, host: "obs.local", port: 4460, password: "segredo-obs" });
    assert.equal("extra" in onDisk.obs, false);
    assert.equal(existsSync(join(dir, "config.json.tmp")), false);
  });
});

test("saveConfig keeps the stored obs.password when empty or missing and clears it only when asked", () => {
  withTempDir((dir, path) => {
    writeFileSync(
      path,
      JSON.stringify({ server: { port: 4016 }, llm: { apiKey: "chave-llm" }, obs: { enabled: true, password: "senha-antiga" } }),
      "utf8",
    );

    const keptWithClearApiKey = saveConfig(path, { obs: { enabled: true, password: "" } }, true);
    assert.equal(keptWithClearApiKey.obs.password, "senha-antiga");
    assert.equal(keptWithClearApiKey.llm.apiKey, "");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).obs.password, "senha-antiga");

    const keptMissing = saveConfig(path, { server: { port: 4017 } }, false);
    assert.equal(keptMissing.obs.password, "senha-antiga");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).obs.password, "senha-antiga");

    const replaced = saveConfig(path, { obs: { password: "senha-nova" } }, false);
    assert.equal(replaced.obs.password, "senha-nova");

    const cleared = saveConfig(path, { obs: { password: "" } }, false, true);
    assert.equal(cleared.obs.password, "");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).obs.password, "");

    const clearedBeatsIncoming = saveConfig(path, { obs: { password: "outra" } }, false, true);
    assert.equal(clearedBeatsIncoming.obs.password, "");
    assert.equal(JSON.parse(readFileSync(path, "utf8")).obs.password, "");
    assert.equal(existsSync(join(dir, "config.json.tmp")), false);
  });
});

test("config: bot.behavior, replyInChat e callByName têm padrão e recusam valor inválido", () => {
  const bot = parseConfig({}).bot;
  assert.equal(bot.behavior, "normal");
  assert.equal(bot.replyInChat, true);
  assert.equal(bot.callByName, true);
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ behavior: "bravo" }, "bot.behavior deve ser normal, acido ou carinhoso"],
    [{ replyInChat: "sim" }, "bot.replyInChat deve ser true ou false"],
    [{ callByName: 1 }, "bot.callByName deve ser true ou false"],
  ];
  for (const [patch, message] of cases) {
    assert.throws(() => parseConfig({ bot: patch }), { message: `Configuração inválida: ${message}` });
  }
});

test("saveConfig mantém behavior/replyInChat/callByName do arquivo quando o bot recebido não os traz", () => {
  const file = { bot: { behavior: "acido", replyInChat: false, callByName: false } };
  withTempConfig(JSON.stringify(file), (path) => {
    const kept = saveConfig(path, { bot: { name: "Mascote" } }, false);
    assert.deepEqual([kept.bot.behavior, kept.bot.replyInChat, kept.bot.callByName], ["acido", false, false]);
    const noBot = saveConfig(path, { server: { port: 4002 } }, false);
    assert.equal(noBot.bot.behavior, "acido");
    const written = saveConfig(path, { bot: { behavior: "carinhoso", replyInChat: true, callByName: true } }, false);
    assert.deepEqual([written.bot.behavior, written.bot.replyInChat, written.bot.callByName], ["carinhoso", true, true]);
    assert.equal(loadConfig(path).bot.behavior, "carinhoso");
  });
});

test("revisão: muda com o que o salvar geral grava; ignora chaves, senhas, a IA e o jeito ao vivo", () => {
  const base = parseConfig({});
  const rev = configRevision(base);
  assert.match(rev, /^[0-9a-f]{16}$/);
  const same = structuredClone(base);
  same.llm.apiKey = "k";
  same.llm.baseUrl = "http://outro.test/v1";
  same.llm.model = "outro";
  same.llm.reasoningEffort = "low";
  same.llm.activeProfile = "b";
  same.llm.profiles = [];
  same.search.apiKey = "k";
  same.obs.password = "s";
  same.bot.behavior = "acido";
  same.bot.replyInChat = false;
  same.bot.callByName = false;
  assert.equal(configRevision(same), rev);
  // A ordem das chaves em memória não importa.
  same.tts = { preset: base.tts.preset, enabled: base.tts.enabled };
  assert.equal(configRevision(same), rev);
  for (const change of [
    (c: typeof base) => (c.tts.enabled = !c.tts.enabled),
    (c: typeof base) => (c.bot.name = "Pipoca"),
    (c: typeof base) => (c.llm.temperature = 0.1),
    (c: typeof base) => (c.streamerbot.replyActions.twitch = "x"),
  ]) {
    const other = structuredClone(base);
    change(other);
    assert.notEqual(configRevision(other), rev);
  }
});
