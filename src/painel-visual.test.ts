import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const panelHtmlUrl = new URL("../overlay/panel.html", import.meta.url);
const panelCssUrl = new URL("../overlay/panel.css", import.meta.url);
const panelTsUrl = new URL("../overlay/src/panel.ts", import.meta.url);

async function readPanel(): Promise<{ html: string; css: string; ts: string }> {
  const [html, css, ts] = await Promise.all([
    readFile(panelHtmlUrl, "utf8"),
    readFile(panelCssUrl, "utf8"),
    readFile(panelTsUrl, "utf8"),
  ]);
  return { html, css, ts };
}

const SECOES = ["ao-vivo", "personalidade", "memoria", "configuracoes", "ajuda"];

function attrValues(html: string, tag: string, attr: string): string[] {
  const tags = html.match(new RegExp(`<${tag}\\b[^>]*>`, "gi")) ?? [];
  const out: string[] = [];
  for (const t of tags) {
    const m = new RegExp(`\\b${attr}="([^"]*)"`, "i").exec(t);
    if (m) out.push(m[1]);
  }
  return out;
}

function tokenBlock(css: string, theme: "dark" | "light"): string {
  const re = new RegExp(`html\\[data-theme="${theme}"\\][^{]*\\{([^}]*)\\}`, "i");
  const m = re.exec(css);
  assert.ok(m, `bloco de tokens do tema ${theme} não encontrado em panel.css`);
  return m[1];
}

function tokens(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  assert.ok(m, `cor hex inválida: ${hex}`);
  const n = parseInt(m[1], 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

test("painel: html em pt-BR, título genérico e folhas de estilo ligadas", async () => {
  const { html, css } = await readPanel();
  assert.match(html, /<html\s+lang="pt-BR"/);
  assert.match(html, /<title>Painel do assistente<\/title>/);
  assert.match(html, /<link\s+rel="stylesheet"\s+href="\/style\.css"\s*\/?>/);
  assert.match(html, /<link\s+rel="stylesheet"\s+href="\/panel\.css"\s*\/?>/);
  assert.ok(html.indexOf("/style.css") < html.indexOf("/panel.css"), "panel.css deve vir depois de style.css");
  assert.doesNotMatch(css, /@font-face/i, "font-face fica em style.css, não duplicar em panel.css");
});

test("painel: sem nome fixo do mascote e sem handlers inline", async () => {
  const { html, css, ts } = await readPanel();
  for (const [nome, texto] of [
    ["panel.html", html],
    ["panel.css", css],
    ["panel.ts", ts],
  ] as const) {
    const nomeAntigo = String.fromCharCode(98, 111, 108, 105, 110, 104, 97);
    assert.doesNotMatch(texto, new RegExp(nomeAntigo, "i"), `${nome} não pode fixar o nome antigo do mascote`);
  }
  assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, "sem atributos de evento inline no HTML");
});

test("painel: pontos de referência (header, nav, main) e 5 seções navegáveis", async () => {
  const { html, ts } = await readPanel();
  assert.match(html, /<header\b/);
  assert.match(html, /<nav\b[^>]*aria-label="[^"]+"/);
  assert.match(html, /<main\b/);
  const navMatch = /<nav\b[^>]*>([\s\S]*?)<\/nav>/.exec(html);
  assert.ok(navMatch, "nav não encontrado");
  const hrefs = [...navMatch[1].matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, SECOES);
  assert.match(navMatch[1], /aria-current="page"/, "item ativo do menu deve começar marcado");
  for (const secao of SECOES) {
    assert.match(html, new RegExp(`<section\\b[^>]*id="${secao}"[^>]*aria-labelledby="titulo-${secao}"`));
  }
  assert.match(html, /id="titulo-ao-vivo"[^>]*tabindex="-1"/, "títulos das seções recebem foco programático");
  assert.match(ts, /setAttribute\("aria-current", "page"\)/);
  assert.match(ts, /removeAttribute\("aria-current"\)/);
  assert.match(ts, /addEventListener\("hashchange"/);
});

test("painel: toda section tem aria-labelledby apontando para um id existente", async () => {
  const { html } = await readPanel();
  const allIds = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const ids = new Set(allIds);
  assert.equal(new Set(allIds).size, allIds.length, "não pode haver id duplicado");
  const sections = html.match(/<section\b[^>]*>/gi) ?? [];
  assert.ok(sections.length >= 12);
  for (const tag of sections) {
    const m = /\baria-labelledby="([^"]+)"/.exec(tag);
    assert.ok(m, `section sem aria-labelledby: ${tag}`);
    assert.ok(ids.has(m[1]), `aria-labelledby aponta para id inexistente: ${m[1]}`);
  }
});

test("painel: todo campo de formulário tem label com for ou aria-label", async () => {
  const { html } = await readPanel();
  const labelsFor = new Set(attrValues(html, "label", "for"));
  const controls = html.match(/<(input|select|textarea)\b[^>]*>/gi) ?? [];
  assert.ok(controls.length >= 60, "esperava todos os campos atuais no painel");
  for (const tag of controls) {
    const id = /\bid="([^"]+)"/.exec(tag)?.[1];
    const aria = /\baria-label="[^"]+"/.test(tag);
    assert.ok(aria || (id !== undefined && labelsFor.has(id)), `campo sem label: ${tag}`);
  }
});

test("painel: todo id usado por byId em panel.ts existe no HTML", async () => {
  const { html, ts } = await readPanel();
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const byIds = [...ts.matchAll(/byId<[^>]+>\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(byIds.length >= 80);
  for (const id of byIds) {
    assert.ok(ids.has(id), `panel.ts procura #${id}, que não existe em panel.html`);
  }
});

test("painel: :focus-visible, alvos >= 40px e prefers-reduced-motion no CSS", async () => {
  const { css } = await readPanel();
  assert.match(css, /:focus-visible\s*\{[^}]*outline:\s*3px solid/);
  assert.match(
    css,
    /\[tabindex="-1"\]:focus[^{]*\{[^}]*outline:\s*3px solid var\(--focus\)[^}]*outline-offset:\s*2px/,
    "títulos com tabindex=-1 precisam de anel de foco visível",
  );
  assert.match(css, /#welcome-title:focus[^{]*\{[^}]*outline:\s*3px solid/);
  assert.doesNotMatch(
    css,
    /(?:\.view-title|#welcome-title|\[tabindex="-1"\])[^{]*\{[^}]*outline:\s*(?:none|0)\b/,
    "nenhum título pode remover o foco sem substituto",
  );
  assert.doesNotMatch(css, /:focus\s*\{[^}]*outline:\s*none/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /@media\s*\(max-width:\s*560px\)/, "layout estreito em <= 560px");
  assert.match(css, /position:\s*fixed;[\s\S]*?bottom:\s*0/, "barra de abas inferior no modo estreito");
  assert.match(css, /min-height:\s*4[0-9]px/);
  for (const regra of [/\.nav a\s*\{[^}]*min-height:\s*4[0-9]px/, /button\s*\{[^}]*min-height:\s*4[0-9]px/]) {
    assert.match(css, regra);
  }
  assert.match(css, /box-shadow:\s*4px 4px 0 var\(--shadow\)/, "cartões com sombra dura");
  assert.match(css, /\*,\s*\*::before,\s*\*::after\s*\{[^}]*animation-duration/, "reduced-motion desliga animações");
});

test("painel: temas claro e escuro passam no contraste WCAG dos pares usados", async () => {
  const { css } = await readPanel();
  const pares: Array<[string, string, number]> = [
    ["ink", "bg", 4.5],
    ["ink", "panel", 4.5],
    ["acc-ink", "acc", 4.5],
    ["muted", "panel", 4.5],
    ["muted", "bg", 4.5],
    ["soft", "panel", 4.5],
    ["err", "panel", 4.5],
    ["line-strong", "panel", 3],
    ["line-strong", "bg2", 3],
    ["focus", "bg", 3],
    ["focus", "panel", 3],
    ["focus", "bg2", 3],
  ];
  for (const tema of ["dark", "light"] as const) {
    const t = tokens(tokenBlock(css, tema));
    for (const [fg, bg, minimo] of pares) {
      assert.ok(t[fg] && t[bg], `token ausente no tema ${tema}: --${fg} ou --${bg}`);
      const valor = contrast(t[fg], t[bg]);
      assert.ok(
        valor >= minimo,
        `tema ${tema}: --${fg} (${t[fg]}) sobre --${bg} (${t[bg]}) tem contraste ${valor.toFixed(2)} < ${minimo}`,
      );
    }
  }
});

test("painel: tokens do tema seguem a direção aprovada", async () => {
  const { css } = await readPanel();
  const escuro = tokens(tokenBlock(css, "dark"));
  const claro = tokens(tokenBlock(css, "light"));
  assert.equal(escuro.bg.toLowerCase(), "#121a14");
  assert.equal(escuro.panel.toLowerCase(), "#1b261d");
  assert.equal(escuro.acc.toLowerCase(), "#5cbf6a");
  assert.equal(escuro.soft.toLowerCase(), "#b8e986");
  assert.equal(escuro.line.toLowerCase(), "#2b3a2e");
  assert.equal(claro.bg.toLowerCase(), "#fffdf5");
});

test("painel: tema salvo em painel-tema, query tema e toggle presente", async () => {
  const { html, ts } = await readPanel();
  assert.match(html, /id="theme-toggle"/);
  assert.match(ts, /"painel-tema"/);
  assert.match(ts, /new URLSearchParams\(location\.search\)\.get\("tema"\)/);
  assert.match(ts, /prefers-color-scheme:\s*light/);
  assert.match(ts, /dataset\.theme/);
  assert.match(ts, /localStorage\.setItem\(PAINEL_TEMA_KEY/);
});

test("painel: mascote por expressão, nome da config e fallback genérico no painel.ts", async () => {
  const { html, ts } = await readPanel();
  assert.match(html, /id="mascot-img"[^>]*src="\/sprites\/neutro-0\.png"[^>]*alt=""/);
  assert.match(html, /Seu assistente/);
  assert.match(ts, /PAINEL_NOME_PADRAO = "Seu assistente"/);
  assert.match(ts, /\/sprites\/\$\{expr\}-0\.png/);
  for (const expr of ["neutro", "feliz", "bravo", "pensando"]) {
    assert.match(ts, new RegExp(`"${expr}"`));
  }
  assert.match(ts, /painelDefinirNome\(c\.bot\.name\)/);
  assert.match(ts, /sbEnabled\.checked && state\.streamerbot === "disconnected"/);
  assert.match(ts, /entry\.kind === "error" && recente\(entry\.time\)/);
  assert.match(ts, /ultima\.kind === "in" && recente\(ultima\.time\)/);
});

test("painel: sem innerHTML com dado dinâmico e texto sempre por textContent", async () => {
  const { ts } = await readPanel();
  assert.doesNotMatch(ts, /\.innerHTML\s*=/);
  assert.doesNotMatch(ts, /insertAdjacentHTML|outerHTML\s*=|document\.write/);
  assert.match(ts, /textContent/);
});

test("painel: registro com filtros por tipo e chips acessíveis", async () => {
  const { html, ts } = await readPanel();
  for (const filtro of ["all", "in", "out", "drop", "error"]) {
    assert.match(html, new RegExp(`data-log-filter="${filtro}"[^>]*aria-pressed="(true|false)"`));
  }
  const chips = html.match(/data-log-filter="/g) ?? [];
  assert.equal(chips.length, 5);
  assert.match(ts, /painelLogFiltro === "all" \? entries : entries\.filter/);
  assert.match(ts, /setAttribute\("aria-pressed"/);
});

test("painel: toda id do painel original continua presente", async () => {
  const { html } = await readPanel();
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const originais = [
    "afk", "afk-state", "ai-status", "alerts-enabled", "alerts-follows", "alerts-min-bits", "alert-test-result",
    "app-border-color", "app-bubble-color", "app-bubble-side", "app-bubble-style", "app-font", "app-font-size",
    "app-hold-seconds", "app-mascot-scale", "app-preview", "app-preview-balloon", "app-preview-mascot",
    "app-text-color", "app-typing-speed", "app-typing-speed-range", "bot-ignore", "bot-name", "bot-triggers",
    "config-form", "config-status", "copy-overlay-url", "copy-status", "llm-api-key", "llm-base-url",
    "llm-clear-key", "llm-key-note", "llm-max-tokens", "llm-model", "llm-preset", "llm-temperature",
    "llm-test-result", "llm-timeout", "log", "memory-enabled", "memory-notes", "mod-anti-spam", "mod-blocklist",
    "mod-global-cooldown", "mod-max-chars", "mod-max-queue", "mod-user-cooldown", "mute", "mute-state",
    "obs-clear-password", "obs-dot", "obs-enabled", "obs-host", "obs-password", "obs-port", "obs-status",
    "overlay-url", "persona-count", "persona-form", "persona-status", "persona-text", "save-config", "save-persona",
    "sb-action-kick", "sb-action-twitch", "sb-action-youtube", "sb-dot", "sb-enabled", "sb-endpoint", "sb-host",
    "sb-port", "sb-status", "search-cooldown", "search-enabled", "search-key-status", "server-port",
    "spontaneous-enabled", "spontaneous-interval", "test-alert", "test-form", "test-llm", "test-status",
    "test-text", "test-tts", "test-user", "tts-enabled", "tts-preset", "tts-test-result", "viewers-body",
    "viewers-clear", "viewers-refresh", "viewers-status", "voice-clip-action", "voice-enabled", "voice-listen",
    "voice-listen-action", "voice-outcome", "voice-scenes",
    "voice-sources", "voice-status", "voice-timeout-kick", "voice-timeout-seconds",
    "voice-timeout-twitch", "voice-timeout-youtube", "voice-transcript", "welcome-card",
    "obs-fetch-resources", "obs-fetch-status", "obs-picker",
  ];
  const faltando = originais.filter((id) => !ids.has(id));
  assert.deepEqual(faltando, []);
});

test("painel: número dos passos e dígitos da marca saem do Pixelify Sans para o Nunito", async () => {
  const { html, css, ts } = await readPanel();
  for (let n = 1; n <= 6; n++) {
    const heading = new RegExp(`<h3 id="onb-step-${n}-title"[^>]*>(.*?)</h3>`).exec(html);
    assert.ok(heading, `título do passo ${n} não encontrado`);
    assert.match(
      heading[1],
      new RegExp(`^<span class="num">${n}\\.</span> [^0-9<][^<]*$`),
      `título do passo ${n} não pode começar com dígito solto no Pixelify: ${heading[1]}`,
    );
  }
  const regraH3 = /\.onb-step h3\s*\{([^}]*)\}/.exec(css);
  assert.ok(regraH3, "regra .onb-step h3 ausente");
  const fonteH3 = /font:\s*(\d+)\s+[^;]*"Pixelify Sans"/.exec(regraH3[1]);
  assert.ok(fonteH3, ".onb-step h3 deve usar Pixelify Sans");
  assert.ok(Number(fonteH3[1]) <= 500, "peso das palavras no Pixelify deve ser <= 500");
  const regraNum = /\.onb-step h3 \.num,\s*\.brand-name \.num\s*\{([^}]*)\}/.exec(css);
  assert.ok(regraNum, "regra .num para títulos e marca ausente");
  assert.match(regraNum[1], /font-family:\s*"Nunito"/, "números precisam usar Nunito");
  assert.match(ts, /painelNomeComNumeros\(assistantNameEl, painelNome\)/);
  assert.match(ts, /num\.className = "num"/);
  assert.match(ts, /num\.textContent = parte/);
});

test("painel: subtítulo do guia tem vírgula e artigo com ou sem nome salvo", async () => {
  const { html, ts } = await readPanel();
  assert.match(html, /id="onboarding-sub"[^>]*>Em 6 passos, seu assistente fica pronto para a sua live\.<\/p>/);
  assert.match(ts, /`Em 6 passos, \$\{nomeSalvo\} fica pronto para a sua live\.`/);
  assert.match(ts, /"Em 6 passos, seu assistente fica pronto para a sua live\."/);
  assert.doesNotMatch(ts, /Em 6 passos \$\{/, "nome inserido no subtítulo precisa da vírgula");
  assert.doesNotMatch(html, /Em 6 passos ele fica/);
});

test("painel: botão desabilitado durante conferência devolve o foco ao teclado", async () => {
  const { ts } = await readPanel();
  for (const botao of ["button", "onbCheckActions", "onbTestOverlay", "onbTestSend"]) {
    assert.match(
      ts,
      new RegExp(`const tinhaFoco = document\\.activeElement === ${botao};`),
      `${botao}: guarda se o foco estava no botão antes de desabilitar`,
    );
    assert.match(
      ts,
      new RegExp(`if \\(tinhaFoco && document\\.activeElement === document\\.body\\) ${botao}\\.focus\\(\\);`),
      `${botao}: devolve o foco depois de reabilitar`,
    );
  }
});

test("painel: botão de rever o primeiro uso e seção de ajuda", async () => {
  const { html, ts } = await readPanel();
  assert.match(html, /id="show-welcome"[^>]*>Rever o primeiro uso</);
  assert.match(ts, /showWelcomeButton\.addEventListener\("click"/);
  assert.match(ts, /showWelcomeButton\.addEventListener\("click", \(\) => \{\s*onbAbrir\(1, false\)/);
  assert.match(html, /id="ajuda"[\s\S]*README\.md/);
});

test("painel: barra fixa de alterações não salvas fica fora do formulário e começa escondida", async () => {
  const { html, ts } = await readPanel();
  const form = /<form id="config-form"[\s\S]*?<\/form>/.exec(html);
  assert.ok(form, "formulário de configuração não encontrado");
  assert.doesNotMatch(form[0], /unsaved-bar/, "a barra não pode ficar dentro de #config-form");
  const barIdx = html.indexOf('id="unsaved-bar"');
  assert.ok(barIdx > html.indexOf("</form>", html.indexOf('id="config-form"')));
  const tag = /<div id="unsaved-bar"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(tag, /\bhidden\b/, "a barra começa escondida");
  assert.match(html, /id="unsaved-message"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /id="unsaved-message"[^>]*>\s*Você tem alterações não salvas\s*<\/p>/);
  assert.match(html, /<button type="button" id="unsaved-save">Salvar<\/button>/);
  assert.match(html, /<button type="button" id="unsaved-discard"[^>]*>Descartar<\/button>/);
  assert.match(ts, /unsavedSaveButton\.addEventListener\("click"/);
  assert.match(ts, /configForm\.requestSubmit\(saveButton\)/, "botão da barra dispara o mesmo submit de #save-config");
  assert.match(ts, /unsavedDiscardButton\.addEventListener\("click"/);
  assert.match(
    ts,
    /if \(await loadConfig\(\)\) setStatus\(configStatus, "Alterações descartadas\.", "ok"\)/,
    "Descartar recarrega /api/config sem reiniciar",
  );
  assert.match(
    ts,
    /window\.addEventListener\("beforeunload", \(event\) => \{[\s\S]*?if \(!formularioSujo\(\)\) return;[\s\S]*?event\.preventDefault\(\);/,
  );
});

test("painel: barra fixa fica acima da barra de abas no modo estreito e não cobre o campo focado", async () => {
  const { css, ts } = await readPanel();
  assert.match(css, /\.unsaved-bar\s*\{[^}]*position:\s*fixed;[^}]*bottom:\s*0;/);
  assert.match(css, /\.unsaved-bar\s*\{[^}]*z-index:\s*25;/);
  assert.match(css, /\.nav\s*\{[^}]*position:\s*fixed;[\s\S]*?z-index:\s*30;/);
  assert.match(css, /\.unsaved-bar-inner\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(
    css,
    /@media\s*\(max-width:\s*560px\)[\s\S]*\.unsaved-bar\s*\{[^}]*bottom:\s*var\(--tabbar-h\);/,
    "a barra precisa ficar acima da barra de abas inferior, encostada nela",
  );
  assert.match(
    css,
    /@media\s*\(max-width:\s*560px\)[\s\S]*html\[data-theme="dark"\][\s\S]*\{[^}]*--tabbar-h:\s*62px;/,
    "no tema escuro --tabbar-h precisa valer 62px no modo estreito (senão a barra cobre as abas)",
  );
  assert.match(css, /@media\s*\(max-width:\s*560px\)[\s\S]*\.unsaved-bar \.actions\s*\{[^}]*grid-template-columns:\s*1fr 1fr;/);
  assert.match(css, /\.panel-body\.com-barra-salvar \.main\s*\{[^}]*padding-bottom:/);
  assert.match(css, /scroll-padding-bottom:/, "campos focados não podem parar atrás da barra");
  assert.match(ts, /scrollIntoView\(\{ block: "nearest" \}\)/);
  assert.match(ts, /const SECOES_COM_CONFIG: PainelSecaoId\[\] = \["ao-vivo", "personalidade", "memoria", "configuracoes"\];/);
  assert.match(ts, /const visivel = !onbAberto && SECOES_COM_CONFIG\.includes\(painelSecaoAtual\) && formularioSujo\(\);/);
  assert.match(ts, /document\.body\.classList\.toggle\("com-barra-salvar", visivel\)/);
});

test("painel: chave da Tavily é colada no painel com status verde ou âmbar e nunca vaza no DOM", async () => {
  const { html, css, ts } = await readPanel();
  assert.match(html, /<label class="field" for="search-api-key">\s*<span>Chave da Tavily<\/span>/);
  assert.match(
    html,
    /id="search-api-key"\s+type="password"\s+autocomplete="off"\s+placeholder="cole aqui a chave que começa com tvly-"/,
  );
  assert.match(html, /for="search-clear-key"[\s\S]*?<span>Remover chave guardada<\/span>/);
  assert.match(html, /id="search-key-status"[^>]*role="status"/);
  assert.match(html, /Grátis para começar; sem chave a pesquisa fica desligada\./);
  assert.match(html, /href="https:\/\/app\.tavily\.com"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(ts, /searchKeyFromEnv = data\.searchKeyFromEnv === true;/);
  assert.match(ts, /searchKeyStored = data\.searchKeyStored === true;/);
  assert.match(ts, /"Chave detectada \(configurada no sistema\)"/);
  assert.match(ts, /"Chave detectada \(salva neste computador\)"/);
  assert.match(ts, /"Chave não configurada"/);
  assert.match(ts, /el\.className = detectada \? "status ok" : "status warn";/);
  assert.match(css, /\.status\.ok\s*\{[^}]*color:\s*var\(--soft\)/);
  assert.match(css, /\.status\.warn\s*\{[^}]*color:\s*var\(--warn\)/);
  assert.match(ts, /apiKey:\s*searchKeyInput\.value\.trim\(\),/);
  assert.match(ts, /clearSearchKey: searchKeyClear\.checked,/);
  assert.match(
    ts,
    /searchKeyInput\.value = "";\s*onbSearchApiKey\.value = "";\s*searchKeyClear\.checked = false;/,
    "a chave sai do DOM depois de salvar",
  );
  const render = /function renderSearchKeyStatus\(\): void \{([\s\S]*?)\n\}/.exec(ts);
  assert.ok(render, "renderSearchKeyStatus ausente");
  assert.doesNotMatch(render[1], /\.value/, "o status não pode ler o valor da chave");
  for (const linha of ts.split(/\r?\n/)) {
    if (!/searchKeyInput\.value|onbSearchApiKey\.value/.test(linha)) continue;
    assert.doesNotMatch(
      linha,
      /textContent|innerHTML|setAttribute|\.title|localStorage|console\.|document\.cookie/,
      `a chave não pode ir para texto, atributo, log ou armazenamento: ${linha}`,
    );
  }
});

test("painel: passo 5 do guia mostra a mesma chave da Tavily quando a pesquisa é ligada", async () => {
  const { html, ts } = await readPanel();
  const step5 = /<section id="onb-step-5"[\s\S]*?<\/section>/.exec(html);
  assert.ok(step5, "passo 5 não encontrado");
  assert.match(step5[0], /id="onb-search-key-box"[^>]*hidden/);
  assert.match(step5[0], /id="onb-search-key-status"[^>]*role="status"/);
  assert.match(step5[0], /<label class="field" for="onb-search-api-key">\s*<span>Chave da Tavily<\/span>/);
  assert.match(
    step5[0],
    /id="onb-search-api-key"[\s\S]*?type="password"[\s\S]*?autocomplete="off"[\s\S]*?placeholder="cole aqui a chave que começa com tvly-"/,
  );
  assert.match(step5[0], /app\.tavily\.com/);
  assert.match(step5[0], /opcional/i);
  assert.match(ts, /for \(const el of \[searchKeyStatus, onbSearchKeyStatus\]\)/);
  assert.equal((ts.match(/Chave detectada/g) ?? []).length, 2, "textos de status compartilhados numa função só");
  assert.match(ts, /onbSearchKeyBox\.hidden = !onbSearchEnabled\.checked;/);
  assert.match(ts, /onbLigarTexto\(searchKeyInput, onbSearchApiKey\);/);
  assert.match(ts, /onbSearchApiKey\.value = searchKeyInput\.value;/);
});

test("painel: salvar sem reinício não navega, limpa os segredos, recarrega o formulário e segue o guia", async () => {
  const { html, ts } = await readPanel();
  const fn = /async function painelSalvarConfig[\s\S]*?\n\}\n/.exec(ts)?.[0] ?? "";
  const applied = /if \(!data\.restarting\) \{[\s\S]*?\n      return true;\n    \}/.exec(fn)?.[0] ?? "";
  for (const field of ["onbLlmApiKey", "obsPassword", "searchKeyInput", "onbSearchApiKey"]) {
    assert.ok(applied.includes(`${field}.value = "";`), `${field} limpo`);
  }
  for (const box of ["obsClearPassword", "searchKeyClear"]) {
    assert.ok(applied.includes(`${box}.checked = false;`), `${box} desmarcado`);
  }
  assert.match(applied, /await loadConfig\(\)/);
  assert.match(applied, /Configuração salva; já está valendo\./);
  assert.match(applied, /button\.disabled = false;/);
  assert.doesNotMatch(applied, /onbIrPara/, "salvar não move o guia");
  assert.doesNotMatch(applied, /location\.href/);
  assert.match(fn, /await waitForServer\(panelUrl\);\s*location\.href = panelUrl;/);
  assert.doesNotMatch(html + ts, /Salvar e reiniciar/);
  assert.match(html, /Só mudar a porta do painel reinicia o assistente/);
});

test("painel: teste de alerta mostra erro quando /api/alert-test responde ok: false", async () => {
  const { ts } = await readPanel();
  const handler = /testAlertButton\.addEventListener\("click",[\s\S]*?\n\}\);/.exec(ts)?.[0] ?? "";
  assert.ok(handler.includes("/api/alert-test"), "handler de teste de alerta ausente");
  assert.match(handler, /await response\.json\(\)/);
  assert.match(handler, /if \(data\.ok === false\)/);
  assert.match(
    handler,
    /setStatus\(alertTestResult,\s*data\.message \?\? "Não foi possível enviar o alerta de teste\.",\s*"error"\)/,
  );
  assert.match(handler, /setStatus\(alertTestResult,\s*"Alerta de teste enviado\.",\s*"ok"\)/);
});

test("painel: aba Memória carrega viewers uma vez ao entrar e não carrega em Ao vivo", async () => {
  const { ts } = await readPanel();
  assert.match(ts, /let viewersCarregados = false;/);
  const fnMatch = /function painelMostrarSecao\([\s\S]*?\n\}/.exec(ts);
  assert.ok(fnMatch, "painelMostrarSecao ausente");
  let loadCalls = 0;
  const ctx = vm.createContext({
    PAINEL_SECOES: ["ao-vivo", "personalidade", "memoria", "configuracoes", "ajuda"],
    painelSecaoAtual: "ao-vivo",
    viewersCarregados: false,
    painelNavLinks: [],
    document: { getElementById: () => null },
    loadViewers: () => {
      loadCalls++;
    },
    atualizarBarraSalvar: () => {},
  });
  const code = stripTypeScriptTypes(
    `${fnMatch[0]}\nglobalThis.mostrar = painelMostrarSecao;`,
    { mode: "strip" },
  );
  vm.runInContext(code, ctx);
  const mostrar = (ctx as { mostrar: (id: string, moverFoco: boolean) => void }).mostrar;

  mostrar("ao-vivo", false);
  assert.equal(loadCalls, 0);

  mostrar("memoria", false);
  assert.equal(loadCalls, 1);

  // Simula o segundo painelMostrarSecao disparado no window "load" com #memoria.
  mostrar("memoria", true);
  assert.equal(loadCalls, 1, "não deve buscar viewers duas vezes na carga inicial de #memoria");

  mostrar("ao-vivo", false);
  assert.equal(loadCalls, 1);

  mostrar("memoria", false);
  assert.equal(loadCalls, 2, "voltar para #memoria deve atualizar a lista");
});

test("painel: linguagem simples sem jargão técnico ou caminhos internos no texto visível", async () => {
  const { html, ts } = await readPanel();
  const visivel = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const jargao of [
    /\bCooldown\b/i,
    /\bURL base\b/i,
    /\bChave de API\b/i,
    /\bMáximo de tokens\b/i,
    /personalidade\.md/i,
    /memoria\/viewers\.json/i,
    /config\.json/i,
    /\bHost\b/,
    /\bEndpoint\b/,
    /\bProvedor\b/,
    /\bTemperatura\b/,
    /\bTempo limite \(ms\)/,
    /\bFila máxima\b/,
    /\bAnti-spam\b/,
  ]) {
    assert.doesNotMatch(visivel, jargao, `texto visível de panel.html ainda contém jargão: ${jargao}`);
  }
  assert.match(visivel, /Serviço de IA/);
  assert.match(visivel, /Endereço do serviço/);
  assert.match(visivel, /Chave de acesso/);
  assert.match(visivel, /Tempo máximo de espera \(ms\)/);
  assert.match(visivel, /Tamanho máximo da resposta/);
  assert.match(visivel, /Criatividade da resposta/);
  assert.match(visivel, /Intervalo entre respostas por pessoa \(segundos\)/);
  assert.match(visivel, /Intervalo mínimo no chat inteiro \(segundos\)/);
  assert.match(visivel, /Máximo de mensagens na fila/);
  assert.match(visivel, /Bloqueio de spam/);
  assert.match(visivel, /Ferramentas → Configurações do servidor WebSocket/);
  assert.match(visivel, /Servers\/Clients/);
  assert.doesNotMatch(ts, /Preset de voz inválido/);
  assert.doesNotMatch(ts, /salva no config\.json|TAVILY_API_KEY/);
  assert.match(ts, /Voz escolhida não foi encontrada\./);
  assert.match(ts, /Não foi possível salvar a configuração\. Tente novamente\./);
  assert.doesNotMatch(ts, /Não foi possível salvar a configuração \(HTTP/);
  assert.doesNotMatch(ts, /pode ficar em cooldown/);
});

test("painel: opções têm explicações curtas ao lado dos campos", async () => {
  const { html } = await readPanel();
  const visivel = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(visivel, /Nightbot ou StreamElements/);
  assert.match(visivel, /Velocidade da digitação \(controle deslizante\)/);
  assert.match(visivel, /Tempo do balão na tela \(segundos\)/);
  assert.match(visivel, /Tamanho do mascote \(1 a 6\)/);
  assert.match(visivel, /Anota fatos curtos sobre quem conversa no chat para lembrar nas próximas lives\./);
  assert.match(html, /<th title="[^"]+">Lives<\/th>/);
  assert.match(html, /<th title="[^"]+">Mensagens<\/th>/);
  assert.match(html, /<th title="[^"]+">Notas<\/th>/);
  assert.match(html, /<th title="[^"]+">Último dia<\/th>/);
  assert.match(visivel, /15000 = 15 s/);
  assert.match(visivel, /120 a 300/);
  assert.match(visivel, /mais direto e previsível/);
  assert.match(visivel, /nomes das ações precisam ser iguais aos criados no Streamer\.bot/i);
  assert.match(visivel, /uma por linha.*nome exato do OBS/i);
  assert.match(visivel, /fila cheia|muitas mensagens chegam juntas/i);
  assert.match(visivel, /escolher um serviço acima preenche o endereço automaticamente/i);
});

test("painel: testes rápidos e ajustes avançados começam recolhidos sem tirar campos do formulário", async () => {
  const { html, css } = await readPanel();
  const aoVivo = html.slice(html.indexOf('id="ao-vivo"'), html.indexOf('id="personalidade"'));
  const quickMatch = /<details id="quick-tests"[^>]*>([\s\S]*?)<\/details>/.exec(aoVivo);
  assert.ok(quickMatch, "#quick-tests ausente em #ao-vivo");
  const quickTag = /<details id="quick-tests"[^>]*>/.exec(aoVivo)?.[0] ?? "";
  assert.doesNotMatch(quickTag, /\bopen\b/, "#quick-tests deve começar fechado");
  assert.match(quickMatch[1], /<summary>Testes rápidos<\/summary>/);
  assert.match(quickMatch[1], /id="test-form"/);
  assert.match(quickMatch[1], /id="test-alert"/);
  assert.doesNotMatch(quickMatch[1], /id="titulo-comando-voz"/, "Comando de voz continua visível fora de #quick-tests");
  assert.ok(aoVivo.indexOf('id="titulo-registro"') < aoVivo.indexOf('id="quick-tests"'), "Registro antes de Testes rápidos");

  const configForm = /<form id="config-form"[\s\S]*?<\/form>/.exec(html)?.[0] ?? "";
  const subGroups: Array<[string, string[]]> = [
    ["sb-advanced", ["sb-host", "sb-port", "sb-endpoint"]],
    ["llm-advanced", ["llm-timeout", "llm-max-tokens", "llm-temperature"]],
    ["obs-advanced", ["obs-host", "obs-port"]],
  ];
  for (const [id, innerIds] of subGroups) {
    const tag = new RegExp(`<details id="${id}"[^>]*>`).exec(configForm)?.[0] ?? "";
    assert.ok(tag, `#${id} ausente dentro de #config-form`);
    assert.match(tag, /\bclass="sub-group"/, `#${id} deve usar class="sub-group"`);
    assert.doesNotMatch(tag, /\bopen\b/, `#${id} deve começar fechado`);
    const body = new RegExp(`<details id="${id}"[^>]*>([\\s\\S]*?)</details>`).exec(configForm)?.[1] ?? "";
    for (const innerId of innerIds) {
      assert.ok(body.includes(`id="${innerId}"`), `#${innerId} deve ficar dentro de #${id}`);
    }
  }
  const obsAdv = /<details id="obs-advanced"[^>]*>[\s\S]*?<\/details>/.exec(configForm)?.[0] ?? "";
  for (const fora of ["obs-enabled", "obs-password", "obs-clear-password"]) {
    assert.doesNotMatch(obsAdv, new RegExp(`id="${fora}"`), `#${fora} fica visível fora de #obs-advanced`);
  }
  const llmAdv = /<details id="llm-advanced"[^>]*>[\s\S]*?<\/details>/.exec(configForm)?.[0] ?? "";
  assert.doesNotMatch(llmAdv, /form="llm-profile-form"/, "editor de perfil fica fora de #llm-advanced");

  assert.match(css, /details\.sub-group\s*>\s*summary\s*\{[^}]*min-height:\s*4[0-9]px/);
  assert.match(html.slice(html.indexOf('id="titulo-ajuda-chat"')), /Testes rápidos/);
});

test("painel: barra salvar do formulário é estática e só #unsaved-bar flutua", async () => {
  const { css, ts } = await readPanel();
  const saveBar = /^\.save-bar\s*\{([^}]*)\}/m.exec(css)?.[1] ?? "";
  assert.ok(saveBar, "regra .save-bar ausente");
  assert.doesNotMatch(saveBar, /position:\s*sticky|bottom:|z-index:/);
  assert.doesNotMatch(css, /\.panel-body\.com-barra-salvar\s+\.save-bar/);
  const mobile = /@media\s*\(max-width:\s*560px\)\s*\{[\s\S]*?\n\}/.exec(css)?.[0] ?? "";
  const mobileSaveBar = /\.save-bar\s*\{([^}]*)\}/.exec(mobile)?.[1] ?? "";
  assert.ok(mobileSaveBar, "regra mobile .save-bar ausente");
  assert.doesNotMatch(mobileSaveBar, /bottom:/);
  assert.doesNotMatch(css, /--unsaved-h/);
  assert.doesNotMatch(ts, /--unsaved-h/);
});

test("painel: OBS direto remove ações antigas e adiciona seletor seguro de cenas e fontes", async () => {
  const { html, css, ts } = await readPanel();
  for (const removed of ["voice-scene-action", "voice-source-action", "voice-replay-action"]) {
    assert.equal(html.includes(removed), false, `${removed} deve sair do HTML`);
    assert.equal(ts.includes(removed), false, `${removed} deve sair de panel.ts`);
  }
  assert.match(html, /<summary>OBS<\/summary>/);
  assert.doesNotMatch(html, /<summary>OBS \(saúde da live\)<\/summary>/);
  assert.match(html, /Conectar ao OBS \(saúde da live, cenas, fontes e replay\)/);
  assert.match(html, /id="obs-fetch-resources"[^>]*type="button"[^>]*>Buscar cenas e fontes do OBS</);
  assert.match(html, /id="obs-fetch-status"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /id="obs-picker"[^>]*hidden/);
  assert.match(css, /\.obs-picker\[hidden\]\s*\{\s*display:\s*none;\s*\}/);

  const pickerStart = ts.indexOf("const MAX_OBS_PICKER_ITEMS = 30;");
  const pickerEnd = ts.indexOf("function formatDay(");
  assert.ok(pickerStart >= 0 && pickerEnd > pickerStart);
  const pickerCode = ts.slice(pickerStart, pickerEnd);
  assert.doesNotMatch(pickerCode, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.match(pickerCode, /textContent\s*=\s*name/);
  assert.match(pickerCode, /atualizarBarraSalvar\(\)/);
  assert.match(pickerCode, /\[obsEnabled, obsHost, obsPort, obsPassword, obsClearPassword\]/);
  assert.match(pickerCode, /obsFetchGeneration\+\+/);
  assert.match(pickerCode, /const gen = \+\+obsFetchGeneration;/);
  assert.match(pickerCode, /if \(gen !== obsFetchGeneration\) return;/);
  assert.match(pickerCode, /if \(gen === obsFetchGeneration\) obsFetchResources\.disabled = false;/);
  assert.match(pickerCode, /OBS_PICKER_MAX_NAME_CHARS\s*=\s*100/);
  assert.match(pickerCode, /ignoredLong/);
});

