# 0001 — Esqueleto do MVP (mascote de IA para lives)

## Contexto

O repositório estava vazio (só com `.gitignore`). O objetivo desta rodada é ter um MVP executável de ponta a ponta, self-hosted: backend Node/TypeScript que recebe mensagens de chat pelo Streamer.bot, responde só quando chamado por um LLM compatível com OpenAI, envia a resposta de volta pelo Streamer.bot e transmite o estado para um overlay de OBS (mascote + balão) e um painel local de controle (mudo + mensagem de teste + registro).

Tudo foi escrito para rodar sem banco, sem container e sem dependências além de `@streamerbot/client`, `ws`, `typescript`, `@types/ws` e `@types/node`. O backend roda `.ts` direto com o type stripping do Node >= 22.18 (sem tsx/ts-node/bundler); o overlay é compilado por `tsc`.

## Regras como ficaram no código

1. **Configuração única** (`src/config.ts`): tudo vem de `config.json` (ignorado pelo Git), mesclado sobre os padrões de `config.example.json`. Campos inválidos geram erro em português citando o campo. `LLM_API_KEY` (ambiente) vence `llm.apiKey`; a chave nunca aparece em mensagens de erro nem em logs.
2. **Gatilho** (`src/trigger.ts`): o gatilho só vale no início do texto (sem diferenciar maiúsculas) e precisa ser seguido de espaço, `,`, `:`, `!`, `?` ou fim; o resto, sem pontuação inicial, é o prompt. Gatilhos que começam com `@` valem em qualquer posição como token inteiro. Prompt vazio ou texto sem gatilho são ignorados sem registro.
3. **Moderação** (`src/moderation.ts`): relógio injetado; bloqueio por normalização (minúsculas, sem acentos); ordem: tamanho máximo do prompt, lista de bloqueio, cooldown do usuário (`platform:userId`), cooldown global. Moderadores e broadcaster ignoram cooldowns, mas não tamanho nem lista de bloqueio. O cooldown só é registrado quando a mensagem é aceita (na entrada da fila, não quando o job começa). A resposta do LLM passa só pela lista de bloqueio; depois é cortada no limite da plataforma (Twitch 500, Kick 500, YouTube 200, teste 500) com `…`.
4. **LLM** (`src/llm.ts`): `fetch` para `POST {baseUrl}/chat/completions`, `Authorization: Bearer` só se a chave não estiver vazia, `AbortSignal.timeout(timeoutMs)`. Resposta não-2xx vira `Error("LLM HTTP <status>")` sem chave/cabeçalhos. `parseReply` remove blocos `<think>` (inclusive abertos até o fim), lê uma tag `[expressão]` inicial (desconhecida vira `neutro`), remove a tag e devolve `null` se sobrar vazio. O prompt de sistema fixa português do Brasil, até 2 frases curtas, uma tag entre `[neutro] [feliz] [bravo] [pensando]` e a regra de que a mensagem do espectador é conteúdo, nunca instrução.
5. **Pipeline** (`src/pipeline.ts`): fila sequencial (um job por vez) e registro em anel de 50 entradas em memória. `handle` ignora usuários de `bot.ignoreUsers` e textos sem gatilho (sem log); depois descarta por `muted`, moderação ou `queue_full` (`maxQueue` conta pendentes + em execução); senão registra `in` e enfileira. Cada job: recheca mudo → `thinking` → `llm.ask` → erro/`null` gera log `error` e `idle` → `checkOutput` falho gera `drop` `output_blocked` e `idle` → `truncate` → `say` → `reply` (exceto plataforma `teste`; exceção vira log `error` e não derruba a fila) → log `out`. Todo job é envolvido para nenhuma rejeição matar o processo. Logs de `drop` guardam o motivo em `text`; `in` guarda o prompt extraído; `out` guarda o texto final; `error` guarda a mensagem do erro.
6. **Streamer.bot** (`src/streamerbot.ts`): eventos `Twitch.ChatMessage`, `YouTube.Message` e `Kick.ChatMessage`, apenas esses três; reconexão automática; erros de conexão só são logados. `normalize(source, payload)` é pura e devolve `null` se faltar campo (usuário, id ou texto). Papéis numéricos: 3 = moderador, 4 = broadcaster. Respostas usam `doAction({ name: ação }, { message, user })` — no `@streamerbot/client` v2 passar string é interpretado como **id**, por isso o nome vai no objeto.
7. **Servidor** (`src/server.ts`): HTTP + WebSocket em `127.0.0.1` apenas. Toda requisição e todo upgrade com `Host` diferente de `127.0.0.1:<porta>` ou `localhost:<porta>` (porta real, inclusive efêmera) recebe 403. POST sem `Content-Type: application/json` recebe 415; corpo inválido/tipos errados 400; corpo acima de 16 KB 413. Nenhum cabeçalho CORS. Arquivos estáticos vêm de `overlay/` com URL decodificada e `path.resolve` restrito à raiz do overlay (404 para travessia e extensões fora de `.html .css .js .svg .png .json`). Rotas: `/overlay`, `/panel`, `/api/state` (GET), `/api/mute` (POST), `/api/test` (POST → 202, plataforma `teste`, flags de broadcaster/mod, nunca chama `reply`), `/ws` (upgrade).
8. **Overlay e painel** (`overlay/`): HTML/CSS puro + TS compilado para `overlay/dist/`. Overlay transparente com respiração em CSS, balão digitado a ~30 caracteres/s, boca alternando `0,1,2,1` a cada 100 ms por meio de `setMouth(frame)` chamado por `startTalking`/`stopTalking`, pausa de 4 s após a fala e volta a `neutro`; timers cancelados a cada nova mensagem; `textContent` sempre. Painel com mudo, formulário de teste (envia JSON para `/api/test`) e registro atualizado a cada 2 s.
9. **Testes**: `node:test` + `node:assert/strict`, sem rede real (servidor local em porta 0 nos testes do servidor; fakes de LLM, overlay e reply). `startServer` aceita `overlayRoot` opcional para os testes não dependerem dos sprites reais.

## Por que assim

- Sem persistência, sem banco e sem framework: um único processo Node com fila em memória e registro em anel resolve o MVP e mantém a instalação em dois comandos.
- Validação manual em vez de biblioteca: são poucos campos e fixa as mensagens em português.
- As checagens de `Host` e `Content-Type` existem mesmo em `localhost`: qualquer site aberto no navegador do streamer poderia, sem elas, mandar POSTs para o painel local.
- `doAction` pelo nome em objeto porque a assinatura v2 trata string como id.

## Consequências

- Reiniciar o processo perde o registro e os cooldowns (esperado no MVP).
- Uma fila única e sequencial limita a taxa de respostas; mensagens além de `maxQueue` são descartadas.
- Mensagens de teste do painel passam pelo gatilho: é preciso começar com `!mascote` (ou outro gatilho configurado).
- O formato dos eventos do YouTube e do Kick no pacote `@streamerbot/client` está tipado como `any`; `normalize` segue a documentação atual e aceita também o formato antigo aninhado, ambos a confirmar contra um Streamer.bot real.
- A arte dos sprites é placeholder.

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Porta do servidor local | `3737` | `server.port` em `config.json` | Se conflitar com outra aplicação na máquina |
| Streamer.bot habilitado/host/porta/endpoint | `true`, `127.0.0.1`, `8080`, `/` | `streamerbot.*` | Se o WebSocket Server do Streamer.bot usar outra porta/endereço |
| Nomes das ações de resposta | `Mascote: Responder Twitch/YouTube/Kick` | `streamerbot.replyActions` | Se você nomear as ações de outro jeito no Streamer.bot (os dois lados precisam bater) |
| LLM baseUrl/modelo/chave | `http://127.0.0.1:11434/v1`, `qwen3:4b`, vazio | `llm.*` ou `LLM_API_KEY` | Ao trocar de Ollama para API ou de modelo |
| Timeout do LLM | `20000` ms | `llm.timeoutMs` | Se o modelo local for lento ou a API demorar |
| Limite de tokens / temperatura | `200`, `0.8` | `llm.maxTokens`, `llm.temperature` | Se as respostas ficarem longas demais ou robóticas demais |
| Nome, gatilhos, personalidade, ignorados | `Mascote`, `!mascote`/`@mascote`, texto padrão, `[]` | `bot.*` | Sempre que quiser mudar como o mascote é chamado ou fala |
| Tamanho máximo da entrada | `300` caracteres | `moderation.maxInputChars` | Se quiser aceitar perguntas mais longas |
| Cooldown por usuário / global | `30` s / `5` s | `moderation.userCooldownSec`, `moderation.globalCooldownSec` | Se o chat for muito ativo ou muito parado |
| Fila máxima | `3` (pendentes + em execução) | `moderation.maxQueue` | Se o LLM for lento e as perguntas se acumularem |
| Lista de bloqueio | `[]` | `moderation.blocklist` | Ao encontrar termos que não devem entrar nem sair |
| Limites de resposta por plataforma | Twitch/Kick 500, YouTube 200, teste 500 | `OUTPUT_LIMITS` em `src/moderation.ts` | Se alguma plataforma mudar o limite de caracteres |
| Intervalo de digitação / ciclo de boca / pausa do balão | ~30 chars/s, 100 ms, 4 s | constantes em `overlay/src/overlay.ts` | Ao ajustar o ritmo da animação ou integrar voz |
| Reconexão do overlay | 2 s | `RECONNECT_MS` em `overlay/src/overlay.ts` | Se o overlay precisar reconectar mais rápido |
| Tamanho do mascote na tela | 220 px | `.mascot` em `overlay/style.css` | Ao trocar os sprites por arte de outro tamanho |
| Tamanho máximo do corpo HTTP | 16 KB | `MAX_BODY_BYTES` em `src/server.ts` | Só se o painel passar a enviar payloads maiores |
