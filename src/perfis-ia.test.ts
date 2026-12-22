import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, request } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyConfig } from "./aplicar-config.ts";
import { applyEnvKey, loadConfigOrDefault } from "./config.ts";
import { createAiProfiles, listModels } from "./perfis-ia.ts";
import { startServer } from "./server.ts";
import type { ServerAdmin, ServerPipeline } from "./server.ts";

interface Call {
  url: string;
  auth: string | undefined;
  body: string;
}

/** Fake OpenAI-compatible provider that records what it receives. */
async function fakeProvider(respond?: (res: ServerResponse, call: Call) => void) {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const call = { url: req.url ?? "", auth: req.headers.authorization, body };
      calls.push(call);
      if (respond) return respond(res, call);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        call.url.endsWith("/models")
          ? JSON.stringify({ data: [{ id: "z" }, { id: "a" }, { id: "a" }, { id: "" }, { id: 3 }] })
          : JSON.stringify({ choices: [{ message: { content: "[feliz] oi" } }] }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    calls,
    close() {
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}

type Reply = { status: number; body: any; text: string; headers: IncomingHttpHeaders };

function call(port: number, path: string, value?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const payload = value === undefined ? undefined : JSON.stringify(value);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: payload === undefined ? "GET" : "POST",
        headers: { ...(payload === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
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

const pipeline: ServerPipeline = {
  handle() {},
  setMuted() {},
  setAfk() {},
  state: () => ({ muted: false, afk: false, log: [] }),
};

const A_KEY = "chave-secreta-a";
const B_KEY = "chave-secreta-b";
const ENV_KEY = "chave-secreta-env";

async function withRoutes(
  fn: (ctx: {
    port: number;
    config: ReturnType<typeof loadConfigOrDefault>["config"];
    path: string;
    file: () => any;
    a: Awaited<ReturnType<typeof fakeProvider>>;
    b: Awaited<ReturnType<typeof fakeProvider>>;
    api: (path: string, value?: unknown) => Promise<Reply>;
  }) => Promise<void>,
  options: { envKey?: string; configured?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "al-rotas-ia-"));
  const previous = process.env.LLM_API_KEY;
  if (options.envKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = options.envKey;
  const a = await fakeProvider();
  const b = await fakeProvider();
  const path = join(dir, "config.json");
  const configured = options.configured ?? true;
  if (configured) {
    writeFileSync(
      path,
      JSON.stringify({
        llm: {
          activeProfile: "padrao",
          profiles: [
            { id: "padrao", name: "A", baseUrl: a.url, model: "ma", apiKey: A_KEY },
            { id: "b", name: "B", baseUrl: b.url, model: "mb", apiKey: B_KEY, reasoningEffort: "low" },
          ],
        },
      }),
    );
  }
  const config = loadConfigOrDefault(path).config;
  const profiles = createAiProfiles({
    config,
    path,
    configured: () => configured,
    apply: (next) => {
      applyEnvKey(next);
      applyConfig(config, next);
    },
    testPrompt: () => ["sistema", "diga oi"],
  });
  const admin = { profiles, getConfig: () => ({ config }) } as unknown as ServerAdmin;
  const server = await startServer({ port: 0, pipeline, admin });
  try {
    await fn({
      port: server.port,
      config,
      path,
      file: () => JSON.parse(readFileSync(path, "utf8")),
      a,
      b,
      api: (route, value) => call(server.port, `/api/llm-profiles${route}`, value),
    });
  } finally {
    await server.close();
    await a.close();
    await b.close();
    if (previous === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

const noKeys = (reply: Reply) => assert.ok(!reply.text.includes("chave-secreta"), `vazou chave: ${reply.text}`);

test("listar, criar, editar, ativar e apagar, sem nunca devolver chave", async () => {
  await withRoutes(async ({ api, a, b, config, file }) => {
    const list = await api("");
    assert.deepEqual(list.body, {
      active: "padrao",
      profiles: [
        { id: "padrao", name: "A", baseUrl: a.url, model: "ma", hasKey: true, keyFromEnv: false },
        { id: "b", name: "B", baseUrl: b.url, model: "mb", hasKey: true, keyFromEnv: false },
      ],
    });
    noKeys(list);

    const created = await api("/save", { name: " C ", baseUrl: `${a.url}/`, model: "mc", apiKey: "chave-secreta-c" });
    assert.equal(created.status, 200, created.text);
    noKeys(created);
    assert.equal(created.body.active, "padrao", "criar não ativa");
    assert.equal(created.body.profiles[2].name, "C");
    assert.equal(created.body.profiles[2].id, created.body.id);
    assert.equal(file().llm.profiles[2].apiKey, "chave-secreta-c");

    const activated = await api("/activate", { id: "b" });
    assert.equal(activated.body.active, "b");
    noKeys(activated);
    assert.equal(file().llm.activeProfile, "b");
    assert.deepEqual(
      [config.llm.baseUrl, config.llm.model, config.llm.apiKey, config.llm.reasoningEffort],
      [b.url, "mb", B_KEY, "low"],
    );

    // Editar o ativo vale na hora, com a mesma chave quando o endereço é o mesmo.
    assert.equal((await api("/save", { id: "b", name: "B", baseUrl: `${b.url}/`, model: "mb2" })).status, 200);
    assert.equal(config.llm.model, "mb2");
    assert.equal(config.llm.apiKey, B_KEY);
    assert.equal(config.llm.reasoningEffort, "low");

    const removed = await api("/delete", { id: created.body.id });
    assert.equal(removed.body.profiles.length, 2);
    noKeys(removed);
    assert.equal(config.llm.profiles!.length, 2);
  });
});

test("endereço novo sem chave nova descarta a chave; clearKey apaga", async () => {
  await withRoutes(async ({ api, a, file }) => {
    const moved = await api("/save", { id: "b", name: "B", baseUrl: a.url, model: "mb" });
    assert.equal(moved.body.profiles[1].hasKey, false);
    assert.equal(file().llm.profiles[1].apiKey, "");
    await api("/save", { id: "padrao", name: "A", baseUrl: a.url, model: "ma", clearKey: true });
    assert.equal(file().llm.profiles[0].apiKey, "");
  });
});

test("test e models só mandam a chave guardada para o endereço em que ela foi salva", async () => {
  await withRoutes(async ({ api, a, b }) => {
    const models = await api("/models", { id: "b", baseUrl: `${b.url}/` });
    assert.deepEqual(models.body, { ok: true, models: ["a", "z"] });
    assert.equal(b.calls[0].url, "/v1/models");
    assert.equal(b.calls[0].auth, `Bearer ${B_KEY}`);

    const tested = await api("/test", { id: "b", baseUrl: b.url, model: "outro" });
    assert.deepEqual(tested.body, { ok: true, text: "oi", expression: "feliz" });
    assert.equal(b.calls[1].auth, `Bearer ${B_KEY}`);
    assert.equal(JSON.parse(b.calls[1].body).model, "outro");
    assert.equal(JSON.parse(b.calls[1].body).reasoning_effort, "low");

    // Endereço trocado no formulário: nenhuma chave guardada sai.
    await api("/models", { id: "b", baseUrl: a.url });
    await api("/test", { id: "b", baseUrl: a.url, model: "m" });
    await api("/models", { baseUrl: a.url });
    await api("/models", { id: "nao-existe", baseUrl: a.url });
    assert.deepEqual(a.calls.map((c) => c.auth), [undefined, undefined, undefined, undefined]);
    await api("/test", { id: "b", baseUrl: a.url, model: "m", apiKey: "digitada" });
    assert.equal(a.calls[4].auth, "Bearer digitada");
  });
});

test("LLM_API_KEY só chega ao padrao, no endereço dele, e nunca ao arquivo ou às respostas", async () => {
  await withRoutes(
    async ({ api, a, b, config, path }) => {
      const list = await api("");
      noKeys(list);
      assert.deepEqual(list.body.profiles.map((p: any) => p.keyFromEnv), [true, false]);
      await api("/models", { id: "padrao", baseUrl: a.url });
      assert.equal(a.calls[0].auth, `Bearer ${ENV_KEY}`);
      await api("/models", { id: "padrao", baseUrl: b.url });
      assert.equal(b.calls[0].auth, undefined);
      assert.equal(config.llm.apiKey, ENV_KEY);
      await api("/activate", { id: "b" });
      assert.equal(config.llm.apiKey, B_KEY);
      await api("/activate", { id: "padrao" });
      assert.equal(config.llm.apiKey, ENV_KEY);
      assert.ok(!readFileSync(path, "utf8").includes(ENV_KEY));
    },
    { envKey: ENV_KEY },
  );
});

test("erros: limites, nome repetido, id desconhecido, apagar o ativo, endereço inválido e falha de gravação", async () => {
  await withRoutes(async ({ api, a, path, file }) => {
    const before = readFileSync(path);
    const base = { name: "C", baseUrl: a.url, model: "m" };
    const cases: Array<[string, unknown, number]> = [
      ["/save", { ...base, name: " b " }, 400],
      ["/save", { ...base, name: "x".repeat(41) }, 400],
      ["/save", { ...base, name: " " }, 400],
      ["/save", { ...base, model: "" }, 400],
      ["/save", { ...base, baseUrl: "ftp://x" }, 400],
      ["/save", { ...base, baseUrl: "http://u:p@x.test" }, 400],
      ["/save", { ...base, apiKey: 3 }, 400],
      ["/save", { ...base, id: "nao-existe" }, 404],
      ["/activate", { id: "nao-existe" }, 404],
      ["/activate", {}, 400],
      ["/delete", { id: "nao-existe" }, 404],
      ["/delete", { id: "padrao" }, 409],
      ["/models", { baseUrl: "ftp://x" }, 400],
      ["/test", { baseUrl: a.url }, 400],
    ];
    for (const [route, body, status] of cases) {
      const reply = await api(route, body);
      assert.equal(reply.status, status, `${route} ${JSON.stringify(body)} ${reply.text}`);
      assert.equal(typeof reply.body.error, "string");
      noKeys(reply);
    }
    assert.ok(readFileSync(path).equals(before), "nada foi gravado");

    for (let i = 0; i < 18; i++) assert.equal((await api("/save", { ...base, name: `n${i}` })).status, 200);
    const full = await api("/save", base);
    assert.equal(full.status, 400);
    assert.match(full.body.error, /20/);
    assert.equal(file().llm.profiles.length, 20);

    mkdirSync(`${path}.tmp`);
    const failed = await api("/activate", { id: "b" });
    assert.equal(failed.status, 500);
    assert.deepEqual(failed.body, { error: "Não foi possível salvar a configuração" });
  });
});

test("antes da primeira configuração: salvar, ativar e apagar 409; models e test funcionam", async () => {
  await withRoutes(
    async ({ api, a, path }) => {
      for (const route of ["/save", "/activate", "/delete"]) {
        const reply = await api(route, { id: "padrao", name: "n", baseUrl: a.url, model: "m" });
        assert.equal(reply.status, 409, route);
      }
      assert.throws(() => readFileSync(path));
      assert.equal((await api("/models", { baseUrl: a.url })).body.ok, true);
      assert.equal((await api("/test", { baseUrl: a.url, model: "m" })).body.ok, true);
    },
    { configured: false },
  );
});

test("provedor que falha: 401, 404, HTML, resposta enorme, redirecionamento, chave ecoada e demora", async () => {
  const other = await fakeProvider();
  const answers: Record<string, (res: ServerResponse, auth: string) => void> = {
    "401": (res, auth) => res.writeHead(401).end(`bad key ${auth}`),
    "404": (res) => res.writeHead(404).end(),
    html: (res, auth) => res.writeHead(200).end(`<html>${auth}</html>`),
    echo: (res, auth) => res.writeHead(200).end(auth.slice("Bearer ".length)),
    shape: (res) => res.writeHead(200).end(JSON.stringify({ models: [] })),
    enorme: (res) => res.writeHead(200).end(`{"data":[{"id":"${"x".repeat(5 * 1024 * 1024)}"}]}`),
    redirect: (res) => res.writeHead(302, { Location: `${other.url}/models` }).end(),
  };
  const bad = await fakeProvider((res, c) => answers[c.url.split("/")[1]](res, c.auth ?? ""));
  const slow = await fakeProvider(() => {});
  const root = bad.url.replace("/v1", "");
  try {
    await withRoutes(async ({ api }) => {
      for (const mode of Object.keys(answers)) {
        const body = { baseUrl: `${root}/${mode}`, apiKey: "chave-secreta-digitada" };
        const models = await api("/models", body);
        assert.equal(models.status, 200, mode);
        assert.equal(models.body.ok, false, mode);
        assert.ok(models.body.friendly.length > 0, mode);
        noKeys(models);
        if (mode === "redirect") continue;
        const tested = await api("/test", { ...body, model: "m" });
        assert.equal(tested.body.ok, false, mode);
        noKeys(tested);
      }
      assert.equal(other.calls.length, 0, "models não segue redirecionamento");
    });
    const late = await listModels(slow.url, "", 50);
    assert.equal(late.ok, false);
    assert.match((late as { friendly: string }).friendly, /demorou/);
  } finally {
    await bad.close();
    await slow.close();
    await other.close();
  }
});

test("um teste de IA por vez, somando /api/llm-test; Host e Origin valem nas rotas novas", async () => {
  let release = () => {};
  const held = await fakeProvider((res) => {
    release = () => res.writeHead(200).end(JSON.stringify({ choices: [{ message: { content: "oi" } }] }));
  });
  try {
    await withRoutes(async ({ api, port }) => {
      const first = api("/test", { baseUrl: held.url, model: "m" });
      while (held.calls.length === 0) await new Promise((done) => setTimeout(done, 10));
      assert.equal((await api("/test", { baseUrl: held.url, model: "m" })).status, 409);
      assert.equal((await call(port, "/api/llm-test", {})).status, 409);
      release();
      assert.equal((await first).body.ok, true);

      for (const path of ["", "/save", "/activate", "/delete", "/models", "/test"]) {
        const value = path === "" ? undefined : {};
        for (const headers of [{ Host: "evil.example" }, { Origin: "http://evil.example" }] as Record<string, string>[]) {
          assert.equal((await call(port, `/api/llm-profiles${path}`, value, headers)).status, 403, path);
        }
      }
    });
  } finally {
    await held.close();
  }
});

test("outro endereço descarta o reasoningEffort, no salvar e no teste; outro modelo mantém", async () => {
  await withRoutes(async ({ api, a, b, file }) => {
    await api("/test", { id: "b", baseUrl: a.url, model: "m" });
    assert.equal(JSON.parse(a.calls[0].body).reasoning_effort, undefined);
    await api("/save", { id: "b", name: "B", baseUrl: `${b.url}/`, model: "outro" });
    assert.equal(file().llm.profiles[1].reasoningEffort, "low");
    await api("/save", { id: "b", name: "B", baseUrl: a.url, model: "outro" });
    assert.ok(!("reasoningEffort" in file().llm.profiles[1]));
  });
});

test("chave digitada é aparada no salvar, testar e buscar modelos; só espaços usa a salva", async () => {
  await withRoutes(async ({ api, b, file }) => {
    await api("/models", { id: "b", baseUrl: b.url, apiKey: "  " });
    await api("/test", { id: "b", baseUrl: b.url, model: "m", apiKey: " nova \n" });
    await api("/models", { id: "b", baseUrl: b.url, apiKey: " nova " });
    assert.deepEqual(b.calls.map((c) => c.auth), [`Bearer ${B_KEY}`, "Bearer nova", "Bearer nova"]);
    await api("/save", { id: "b", name: "B", baseUrl: b.url, model: "mb", apiKey: "   " });
    assert.equal(file().llm.profiles[1].apiKey, B_KEY);
    await api("/save", { id: "b", name: "B", baseUrl: b.url, model: "mb", apiKey: " outra " });
    assert.equal(file().llm.profiles[1].apiKey, "outra");
  });
});
