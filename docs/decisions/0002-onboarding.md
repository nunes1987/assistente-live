# 0002 — Início em um clique e configuração pelo painel

## Contexto

O MVP pedia instalar dependências pelo terminal, copiar `config.example.json` para `config.json` e editar JSON à mão. O objetivo desta rodada é que um streamer não técnico dê duplo clique em `iniciar.bat`, veja o painel abrir no navegador e configure tudo (Streamer.bot, IA, mascote, moderação e porta) por ali, sem PowerShell e sem JSON — e que salvar reinicie o mascote sozinho.

## Regras como ficaram no código

1. **`iniciar.bat`** (raiz, CRLF por `.gitattributes`): entra na pasta do script, confere se há Node.js e se a versão é 22.18 ou mais nova (senão abre https://nodejs.org e explica), roda `npm.cmd install` se não existir `node_modules\`, compila o overlay (`npm.cmd run build:overlay`) e executa `node src\index.ts --open`. Textos de `echo` só em ASCII para não depender da página de código do Windows.
2. **Configuração** (`src/config.ts`):
   - `parseConfig(raw)` valida e mescla sobre `DEFAULT_CONFIG` (incluindo `streamerbot.replyActions`) **sem** aplicar `LLM_API_KEY`.
   - `loadConfig(path)` mantém o comportamento antigo: arquivo ausente, JSON malformado ou campo inválido geram as mesmas mensagens em português; `LLM_API_KEY` continua sendo aplicada antes da validação.
   - `loadConfigOrDefault(path)` devolve `{ config, configured: false }` com uma cópia profunda dos padrões (mais `LLM_API_KEY`, se houver) quando `config.json` não existe. Arquivo malformado ou inválido continua derrubando a inicialização: nunca sobrescrevemos o arquivo quebrado do usuário.
   - `saveConfig(path, input, clearApiKey)` lê a chave atual do arquivo (arquivo ausente ou malformado → `""`), aplica a regra da chave, valida com `parseConfig` e só então grava: escreve `config.json.tmp` em UTF-8 sem BOM, JSON com 2 espaços e quebra de linha final, e renomeia por cima de `config.json`. Configuração inválida lança erro citando o campo e não toca no arquivo.
3. **Chave de API**: fica em `config.json` (ignorado pelo Git). Regra ao salvar: `clearApiKey: true` → `""`; campo `llm.apiKey` vazio ou ausente → mantém a chave do arquivo; não vazio → substitui. A chave nunca sai do servidor para o navegador (`GET /api/config` devolve `llm.apiKey: ""` mais `hasApiKey` e `apiKeyFromEnv`). `LLM_API_KEY` no ambiente vence na hora de carregar e **nunca** é gravada no arquivo.
4. **Reinício por código de saída 75** (`src/index.ts` como supervisor, `src/app.ts` como aplicação):
   - O supervisor sobe `process.execPath src/app.ts` com `stdio: ["inherit", "pipe", "inherit"]`, repassa o stdout do filho e observa o código de saída.
   - Código **75** → sobe o filho de novo. Qualquer outro código (ou sinal) → o supervisor termina com aquele código (ou 1).
   - `POST /api/config` válido responde `200 { restarting: true, panelUrl }` e, só depois que a resposta termina (`res.on("finish")`), o app agenda `shutdown(75)` para ~300 ms depois. `shutdown` desconecta o Streamer.bot, fecha o servidor e sai com o código pedido.
   - `shouldRestart(code)` é pura e testada sem subir processos.
   - O supervisor ignora SIGINT: o Ctrl+C do console chega ao filho, que encerra com código 0, e o supervisor termina com o mesmo código.
5. **Abrir o navegador uma vez** (`--open`): só na primeira subida do supervisor; ele lê a primeira linha com `Painel:` do stdout do filho e abre a URL no navegador padrão (`cmd /c start "" <url>` no Windows, `open` no macOS, `xdg-open` no Linux). Reinícios por 75 não reabrem o navegador.
6. **Rotas novas** (`src/server.ts`, mesmas checagens de `Host` e `readJsonBody` das existentes):
   - `GET /api/state` ganha `configured: boolean` e `streamerbot: "disabled" | "connecting" | "connected" | "disconnected"`. Sem `admin` (testes e usos antigos), devolve `configured: true` e `streamerbot: "disabled"`.
   - `GET /api/config` → `{ config (llm.apiKey sempre ""), hasApiKey, apiKeyFromEnv, configured }`.
   - `POST /api/config` body `{ config, clearApiKey?: boolean }`; inválido → `400 { error }` em JSON com a mensagem em português e arquivo intacto; válido → grava e responde `200 { restarting: true, panelUrl: "http://127.0.0.1:<nova porta>/panel" }`. `clearApiKey` não booleano → 400.
   - `POST /api/llm-test` body `{}` → faz um `llm.ask` com o prompt de sistema atual e o texto `Painel (teste) disse: diga oi em uma frase`; devolve `200 { ok: true, text, expression }` ou `200 { ok: false, error }` (a mensagem de erro nunca contém a chave nem cabeçalhos). Um teste por vez: chamada concorrente → `409 { error: "teste em andamento" }`.
   - Sem `admin`, as três rotas novas respondem 404.
7. **Status do Streamer.bot** (`src/streamerbot.ts`): `status()` começa em `connecting`, vai para `connected` no `onConnect` e para `disconnected` no `onDisconnect` (ou se o cliente nem iniciar). `onError` não muda o estado. A transição fica na função pura `nextStatus(current, event)`.
8. **Painel** (`overlay/`): barra de status (Streamer.bot com indicador colorido + modelo de IA), cartão de boas-vindas quando `configured` é falso com os 3 passos e botão "Copiar" da URL do overlay, e formulário de configuração preenchido por `GET /api/config` com presets de provedor (Ollama local, OpenRouter, Groq, OpenAI, Personalizado). "Testar IA" chama `/api/llm-test` (usa a configuração já salva); "Salvar e reiniciar" envia `/api/config`, mostra o erro ao lado do formulário em caso de 400, e em caso de 200 mostra "Reiniciando…" e consulta `/api/state` da `panelUrl` a cada 1 s por até 30 s (com `mode: "no-cors"` para funcionar mesmo quando a porta muda, já que o servidor não envia CORS) antes de navegar para `panelUrl`. Listas vão como arrays de textos (vírgula para gatilhos/ignorados, uma por linha para bloqueio), números como números. Todo texto dinâmico usa `textContent`.
9. **Primeira execução** (`src/app.ts`): sem `config.json`, sobe com os padrões e `configured: false` e imprime `Primeira execução: abra o painel para configurar.`. A linha `Painel:` continua sendo impressa como antes.

## Por que assim

- **Reiniciar saindo com 75** em vez de recarregar cada componente em memória: o supervisor é minúsculo, o processo novo relê a configuração do zero (LLM, moderação, pipeline, porta, Streamer.bot) e não há estado parcial entre configurações.
- **Arquivo ausente não é erro**: o primeiro contato vira o painel, sem etapa de copiar exemplo. Arquivo presente e quebrado continua sendo erro para não apagar configuração de quem errou uma vírgula.
- **Chave só de escrita**: o painel nunca recebe a chave; o servidor decide entre manter, trocar ou limpar. Isso também evita que o campo `type="password"` revele a chave no HTML ou no DOM.
- **Supervisor sem dependências e sem reabrir o navegador**: evita loop de abas a cada reinício.
- **Teste de IA pela mesma função `llm.ask` do pipeline**: testa exatamente o endpoint, o modelo e a chave em uso, e a tag `[expressão]` é removida pelo mesmo `parseReply`.

## Consequências

- O teste de IA não altera o overlay nem o registro; é só um pedido único e não pode rodar em paralelo com outro.
- Salvar sempre reinicia o processo: o registro em memória e os cooldowns são perdidos (já era assim ao fechar o app).
- "Testar IA" usa a configuração salva, não os valores ainda não salvos do formulário.
- Se o navegador não abrir (ambiente sem navegador padrão), as URLs continuam impressas no console; a falha é ignorada para não derrubar o mascote.
- O `iniciar.bat` depende de `npm.cmd` no PATH (vem com o Node.js no Windows); em sistemas fora do Windows, use `npm start` ou `node src/index.ts --open`.

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Código de saída que pede reinício | `75` | `shutdown(75)` em `src/app.ts` e `shouldRestart` em `src/index.ts` | Se 75 passar a ter outro significado no processo filho |
| Atraso antes de sair após salvar | `300` ms | `setTimeout` em `admin.onSaved` (`src/app.ts`) | Se o navegador não terminar de ler a resposta antes do processo sair |
| Intervalo e limite do polling de reinício | 1 s, 30 tentativas | `RESTART_POLL_MS` e `RESTART_POLL_ATTEMPTS` em `overlay/src/panel.ts` | Em máquinas muito lentas para subir o servidor |
| Intervalo de atualização do painel | `2000` ms | `REFRESH_MS` em `overlay/src/panel.ts` | Se o registro precisar ser mais ágil |
| Porta padrão do painel/overlay | `3737` | `server.port` (padrão em `src/config.ts`, ou pelo painel) | Se conflitar com outra aplicação |
| Porta padrão do WebSocket Server do Streamer.bot | `8080` | `streamerbot.port` (painel ou `config.json`) | Se o Streamer.bot usar outra porta |
| Presets de provedor de IA | Ollama `http://127.0.0.1:11434/v1` + `qwen3:4b`; OpenRouter, Groq, OpenAI | `PRESETS` em `overlay/src/panel.ts` | Quando um provedor mudar de URL ou modelo recomendado |
| Versão mínima do Node.js | 22.18 | `engines` em `package.json` e checagem em `iniciar.bat` | Se o projeto passar a usar recurso de versão mais nova |
