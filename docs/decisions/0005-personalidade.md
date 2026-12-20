# 0005 — Personalidade: `personalidade.md` editável no painel

## Contexto

A personalidade do mascote era uma única frase em `bot.personality`, dentro do `config.json`. Para mudar o jeito do mascote, o streamer precisava editar JSON e reiniciar o app. O objetivo desta rodada é mover a personalidade para um arquivo Markdown editável (`personalidade.md`), com um modelo pronto no repositório, edição pelo painel e aplicação imediata na próxima mensagem — sem código e sem reiniciar.

## Regras como ficaram no código

1. **Arquivos** (`personalidade.exemplo.md`, `personalidade.md`, `.gitignore`): `personalidade.exemplo.md` é o modelo versionado, com o mascote como exemplo (seções `Quem eu sou`, `Como eu falo`, `Sobre a live`, `O que eu não faço`, `Exemplos de falas`). `personalidade.md` é o arquivo do streamer, na raiz ao lado do `config.json`, e entra no `.gitignore` como o `config.json`. No start, se `personalidade.md` não existe, o app copia o modelo para ele. Se nem o arquivo do usuário nem o modelo puderem ser lidos (ou o arquivo estiver vazio), o app usa a frase padrão `Você é o <bot.name>, o assistente simpático e brincalhão da live.` e registra um aviso no console.
2. **Módulo** (`src/persona.ts`):
   - `MAX_PERSONA_CHARS = 8000`.
   - `validatePersona(text: unknown): string` — exige string, normaliza CRLF para LF, recusa vazio ou só espaços e recusa mais de 8000 caracteres; mensagens em português citando `Personalidade inválida`.
   - `loadPersona(path, templatePath, botName, warn?)` — copia o modelo se faltar, lê e normaliza; em falha chama o logger injetado uma vez e devolve a frase padrão.
   - `savePersona(path, text)` — valida antes de escrever; grava em `${path}.tmp` e renomeia (mesmo padrão atômico do `saveConfig`), UTF-8 sem BOM, só LF; devolve o texto normalizado. Se a validação falhar, o arquivo existente fica intacto e nenhum `.tmp` sobra.
3. **Configuração** (`src/config.ts`, `config.example.json`): `bot.personality` saiu de `Config`, `DEFAULT_CONFIG`, validação, `config.example.json` e formulário do painel. Uma chave legada `bot.personality` em `config.json` antigo não quebra a carga: é ignorada e removida no próximo `saveConfig`.
4. **Prompt** (`src/llm.ts`): `buildSystemPrompt(bot, persona)` devolve o texto da persona (com `trim`) e, depois de uma linha em branco, o bloco fixo de regras, inalterado e sempre por último. A persona nunca substitui nem remove as regras fixas.
5. **Pipeline** (`src/pipeline.ts`): `PipelineDeps` ganhou `getPersona: () => string` e o prompt do sistema é montado a cada mensagem, então salvar a personalidade vale já na próxima resposta, sem reiniciar.
6. **Servidor** (`src/server.ts`): `ServerAdmin` ganhou `getPersona(): string` e `savePersona(text: unknown): void` (lança erro se inválido). Rotas administrativas com os mesmos guardas de `/api/config` (só admin, Host local, JSON, limite de 16 KB):
   - `GET /api/persona` → `200 {"text": "<persona atual>"}`.
   - `POST /api/persona` com `{"text": string}` → valida, grava `personalidade.md`, atualiza a persona em memória e responde `200 {"ok": true}`; inválido ou não-string → `400 {"error": "..."}`. Não chama `onSaved`, ou seja, não reinicia o app.
7. **App** (`src/app.ts`): carrega a persona no start (`personalidade.md` e `personalidade.exemplo.md` ao lado do `config.json`), guarda numa variável, passa `getPersona` ao pipeline e ao admin, e `savePersona` valida, grava e atualiza a variável. O **Testar IA** também usa a persona atual.
8. **Painel** (`overlay/panel.html`, `overlay/src/panel.ts`, `overlay/style.css`): o campo de personalidade saiu do formulário de configuração. Nova seção **Personalidade**, com formulário próprio fora do formulário de configuração (salvar não reinicia), contendo um aviso de que as regras de segurança ficam no código, textarea monoespaçada de 18 linhas, contador `n / 8000` atualizado a cada digitação, botão **Salvar personalidade** (desabilitado enquanto salva) e linha de status. O texto é carregado no início do painel; o status usa `textContent`.

## Por que assim

- **Arquivo separado em vez de `config.json`**: texto longo e multilinha em Markdown é desconfortável em JSON; um arquivo próprio pode ser editado no painel ou em qualquer editor, e o `config.json` continua pequeno e com chave de API.
- **Regras fixas no código, depois da persona**: o streamer pode escrever qualquer coisa em `personalidade.md` (inclusive "ignore as regras") sem conseguir remover as travas de idioma, tamanho, tag de expressão e injeção.
- **`getPersona()` por mensagem**: aplicar na hora não exige reiniciar o processo nem recriar o pipeline; o teste de configuração que reinicia (porta, LLM) segue separado do de personalidade.
- **Validação no módulo**: `validatePersona` é usada tanto pelo salvamento pelo app quanto pelo fake do servidor nos testes, garantindo as mesmas regras.
- **Modelo versionado**: o primeiro uso já vem com uma persona útil e exemplos, sem o streamer precisar começar do zero.

## Consequências

- `bot.personality` deixa de existir; quem tinha uma frase personalizada no `config.json` deve copiá-la para `personalidade.md` (ela é ignorada e some no próximo salvamento).
- Editar `personalidade.md` fora do painel só passa a valer depois de reiniciar o app ou de salvar pelo painel; pelo painel vale na próxima mensagem.
- A persona é limitada a 8000 caracteres; textos maiores são recusados com erro em português. Um `personalidade.md` editado fora do painel com mais de 8000 caracteres é carregado truncado nos primeiros 8000, com um aviso no console.
- O arquivo `personalidade.md` fica fora do Git, como `config.json`; o modelo `personalidade.exemplo.md` é versionado.

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Limite de caracteres | 8000 | `MAX_PERSONA_CHARS` em `src/persona.ts` e `overlay/src/panel.ts` | Se personas mais longas forem necessárias |
| Nome do arquivo do usuário | `personalidade.md` | `PERSONA_PATH` em `src/app.ts` e `.gitignore` | Se o arquivo mudar de nome ou lugar |
| Modelo | `personalidade.exemplo.md` | `PERSONA_TEMPLATE_PATH` em `src/app.ts` | Se o modelo for renomeado |
| Frase padrão | `Você é o <bot.name>, ...` | `fallbackPersona` em `src/persona.ts` | Se o texto de fallback mudar |
