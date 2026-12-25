import { test } from "node:test";
import assert from "node:assert/strict";
import { friendlyError, redact } from "./erros.ts";

test("friendlyError maps unreachable AI and includes baseUrl when given", () => {
  const withUrl = friendlyError("fetch failed", { baseUrl: "http://127.0.0.1:11434/v1" });
  assert.ok(withUrl.includes("http://127.0.0.1:11434/v1"));
  assert.ok(withUrl.includes("Ollama"));
  assert.equal(withUrl, friendlyError("connect ECONNREFUSED 127.0.0.1:11434", { baseUrl: "http://127.0.0.1:11434/v1" }));
  const withoutUrl = friendlyError("fetch failed");
  assert.ok(withoutUrl.includes("Ollama"));
  assert.ok(!withoutUrl.includes("undefined"));
});

test("friendlyError maps missing model and suggests ollama pull", () => {
  const text = friendlyError("LLM HTTP 404", { model: "qwen3:4b" });
  assert.ok(text.includes("qwen3:4b"));
  assert.ok(text.includes("ollama pull qwen3:4b"));
  const noModel = friendlyError("LLM HTTP 404");
  assert.ok(noModel.includes("ollama pull"));
  assert.ok(!noModel.includes("undefined"));
});

test("friendlyError maps auth, rate limit, timeout and Streamer.bot refusal", () => {
  for (const raw of ["LLM HTTP 401", "LLM HTTP 403"]) {
    const text = friendlyError(raw);
    assert.ok(/chave/i.test(text), raw);
    assert.ok(/recusada/i.test(text), raw);
  }
  const limited = friendlyError("LLM HTTP 429");
  assert.ok(/limite/i.test(limited));
  assert.ok(/aguarde/i.test(limited));
  const slow = friendlyError("This operation was aborted due to timeout");
  assert.ok(/demorou|modelo menor/i.test(slow));
  const refused = friendlyError("Request failed");
  assert.ok(refused.includes("Streamer.bot"));
  assert.ok(refused.includes("EXATAMENTE"));
});

test("friendlyError returns unknown text unchanged and never echoes keys", () => {
  assert.equal(friendlyError("falha ao chamar o modelo"), "falha ao chamar o modelo");
  const leaky = friendlyError("LLM HTTP 401 Authorization: Bearer sk-FAKE-SECRET", { model: "m" });
  assert.ok(!leaky.includes("sk-FAKE-SECRET"));
  assert.ok(!leaky.includes("Authorization"));
});

test("friendlyError redige credenciais no fallback e corta em 300 caracteres", () => {
  const bearer = friendlyError("falha Authorization: Bearer abc123def456");
  assert.ok(!bearer.includes("abc123def456"), bearer);
  assert.ok(!bearer.toLowerCase().includes("authorization"), bearer);
  assert.ok(bearer.includes("[oculto]"), bearer);

  const sk = friendlyError("erro ao chamar sk-abcdef1234567890 no provedor");
  assert.ok(!sk.includes("sk-abcdef1234567890"), sk);
  assert.ok(sk.includes("[oculto]"), sk);

  const comToken = friendlyError("api_key=segredo123 retornou 500");
  assert.ok(!comToken.includes("segredo123"), comToken);
  assert.ok(comToken.includes("[oculto]"), comToken);

  const comSenha = friendlyError("password: hunter2recusada");
  assert.ok(!comSenha.includes("hunter2recusada"), comSenha);

  const hex = friendlyError("id inválido 0123456789abcdef0123456789abcdef0123456789abcdef");
  assert.ok(!hex.includes("0123456789abcdef0123456789abcdef"), hex);

  const base64 = friendlyError(`corpo: ${"QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5"} fim`);
  assert.ok(!base64.includes("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5"), base64);

  const corpoOllama = friendlyError(
    '{"error":{"message":"invalid api key sk-or-v1-abcdef1234567890","type":"invalid_request_error"}}',
  );
  assert.ok(!corpoOllama.includes("sk-or-v1-abcdef1234567890"), corpoOllama);
  assert.ok(corpoOllama.includes("[oculto]"), corpoOllama);

  const curto = friendlyError('{"error":"model not found"}');
  assert.equal(curto, '{"error":"model not found"}', "corpo curto sem segredo passa igual");

  const longo = friendlyError("falha ".repeat(80));
  assert.equal(longo.length, 301, "fallback cortado em 300 + reticências");
  assert.ok(longo.endsWith("…"));
});

test("redact e friendlyError escondem chaves tvly-", () => {
  const key = "tvly-FAKE-NOT-REAL";
  const texto = redact(`falha ao autenticar com ${key} no provedor`);
  assert.ok(!texto.includes(key), texto);
  assert.ok(texto.includes("[oculto]"), texto);

  const amigavel = friendlyError(`erro inesperado: ${key}`);
  assert.ok(!amigavel.includes(key), amigavel);
  assert.ok(amigavel.includes("[oculto]"), amigavel);

  const comCabecalho = friendlyError(`Authorization: Bearer ${key}`);
  assert.ok(!comCabecalho.includes(key), comCabecalho);

  assert.equal(redact("tvly-FAKE"), "tvly-FAKE", "sufixo curto demais não é tratado como chave");
});

test("friendlyError redige a URL com usuario:senha no fetch failed", () => {
  const comSenha = friendlyError("fetch failed", { baseUrl: "https://user:secretpass@example.com/v1" });
  assert.ok(!comSenha.includes("secretpass"), comSenha);
  assert.ok(!comSenha.includes("user:"), comSenha);
  assert.ok(comSenha.includes("https://[oculto]@example.com/v1"), comSenha);
  assert.ok(comSenha.startsWith("Não consegui falar com a IA em "), comSenha);

  const normal = friendlyError("fetch failed", { baseUrl: "http://127.0.0.1:11434/v1" });
  assert.equal(
    normal,
    "Não consegui falar com a IA em http://127.0.0.1:11434/v1. Se for o Ollama, abra o programa e tente de novo.",
    "mensagem mapeada com URL normal fica inalterada",
  );
});

test("friendlyError redige e limita modelo e URL no contexto (404 e fetch failed)", () => {
  const modelo = friendlyError("LLM HTTP 404", { model: "gpt-x sk-AAAAAAAAAAAAAAAAAAAA" });
  assert.ok(modelo.includes("[oculto]"), modelo);
  assert.ok(!modelo.includes("sk-AAAAAAAAAAAAAAAAAAAA"), modelo);
  assert.ok(!modelo.includes("sk-"), modelo);

  const url = friendlyError("fetch failed", { baseUrl: "https://admin:senhaforte@example.com/v1" });
  assert.ok(url.includes("[oculto]"), url);
  assert.ok(!url.includes("admin"), url);
  assert.ok(!url.includes("senhaforte"), url);

  const modeloLongo = friendlyError("LLM HTTP 404", { model: "mod.elo.".repeat(20) });
  assert.ok(!modeloLongo.includes("mod.elo.".repeat(16)), "modelo limitado a 120 caracteres");
  assert.ok(modeloLongo.includes("mod.elo.".repeat(15)));

  const urlLonga = friendlyError("fetch failed", { baseUrl: `http://127.0.0.1:11434/${"ab.".repeat(100)}` });
  assert.ok(!urlLonga.includes(`http://127.0.0.1:11434/${"ab.".repeat(33)}`), "URL limitada a 120 caracteres");
  assert.ok(urlLonga.includes(`http://127.0.0.1:11434/${"ab.".repeat(32)}`));

  assert.equal(
    friendlyError("LLM HTTP 404", { model: "qwen3:4b" }),
    "O modelo qwen3:4b não está disponível. No Ollama, rode `ollama pull qwen3:4b`.",
    "modelo normal continua igual",
  );
  assert.equal(
    friendlyError("fetch failed", { baseUrl: "http://127.0.0.1:11434/v1" }),
    "Não consegui falar com a IA em http://127.0.0.1:11434/v1. Se for o Ollama, abra o programa e tente de novo.",
    "URL normal continua igual",
  );
});

test("friendlyError mantém inalteradas as mensagens mapeadas de 401, 404 e fetch failed", () => {
  assert.equal(
    friendlyError("LLM HTTP 401 Authorization: token=abc"),
    "A chave de API foi recusada. Confira a chave e o provedor nas Configurações.",
  );
  assert.equal(
    friendlyError("LLM HTTP 404"),
    "O modelo configurado não está disponível. No Ollama, rode `ollama pull <modelo>`.",
  );
  assert.equal(
    friendlyError("LLM HTTP 404", { model: "qwen3:4b" }),
    "O modelo qwen3:4b não está disponível. No Ollama, rode `ollama pull qwen3:4b`.",
  );
  assert.equal(
    friendlyError("fetch failed"),
    "Não consegui falar com a IA. Se for o Ollama, abra o programa e tente de novo.",
  );
  assert.equal(
    friendlyError("Request failed"),
    "O Streamer.bot recusou a ação. O nome da ação precisa ser EXATAMENTE o que está no painel.",
  );
  assert.equal(redact("texto normal sem segredo"), "texto normal sem segredo");
});

test("friendlyError preserva nomes longos de modelos e continua redigindo segredos explícitos no contexto", () => {
  const modeloLongo = "deepseek-r1-distill-qwen-32b-instruct";
  assert.equal(
    friendlyError("LLM HTTP 404", { model: modeloLongo }),
    `O modelo ${modeloLongo} não está disponível. No Ollama, rode \`ollama pull ${modeloLongo}\`.`,
  );

  const casosSegredo = [
    ["LLM HTTP 404", { model: "gpt-x sk-AAAAAAAAAAAAAAAAAAAA" }, "sk-"],
    ["LLM HTTP 404", { model: "gpt-x tvly-FAKE-NOT-REAL" }, "tvly-"],
    ["LLM HTTP 404", { model: "gpt-x Bearer abc123def456" }, "abc123def456"],
    ["LLM HTTP 404", { model: "gpt-x token=segredo" }, "segredo"],
    ["LLM HTTP 404", { model: "gpt-x 0123456789abcdef0123456789abcdef" }, "0123456789abcdef"],
    ["fetch failed", { baseUrl: "https://admin:senhaforte@example.com/v1" }, "senhaforte"],
    ["fetch failed", { baseUrl: "https://example.com/v1?token=segredo" }, "segredo"],
  ] as const;
  for (const [raw, ctx, segredo] of casosSegredo) {
    const out = friendlyError(raw, ctx);
    assert.ok(out.includes("[oculto]"), out);
    assert.ok(!out.includes(segredo), out);
  }

  const base64Token = "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345+/==";
  assert.equal(redact(base64Token), "[oculto]");
});

test("friendlyError redige ?key= e tokens opacos em baseUrl preservando demais params", () => {
  const opaco = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIz";
  const comOpaco = friendlyError("fetch failed", { baseUrl: `https://api.example.com/v1?key=${opaco}` });
  assert.ok(comOpaco.includes("https://api.example.com/v1?"), comOpaco);
  assert.ok(comOpaco.includes("[oculto]"), comOpaco);
  assert.ok(!comOpaco.includes(opaco), comOpaco);

  const comParam = friendlyError("fetch failed", { baseUrl: "https://api.example.com/v1?key=segredo123&mode=fast" });
  assert.ok(comParam.includes("https://api.example.com/v1?[oculto]&mode=fast"), comParam);
  assert.ok(!comParam.includes("segredo123"), comParam);

  const modeloLongo = "deepseek-r1-distill-qwen-32b-instruct";
  assert.equal(
    friendlyError("LLM HTTP 404", { model: modeloLongo }),
    `O modelo ${modeloLongo} não está disponível. No Ollama, rode \`ollama pull ${modeloLongo}\`.`,
  );
});
