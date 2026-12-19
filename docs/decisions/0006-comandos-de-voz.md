# 0006 — Comandos de voz: atalho → painel → LLM com ferramentas

## Contexto

O mascote só era comandado pelo chat ou pelo painel, e tudo que ele fazia era falar. Esta rodada deixa o streamer comandar o mascote por voz: um atalho no Streamer.bot pede ao painel para ouvir uma frase, o app manda a transcrição para o LLM com ferramentas e o mascote responde em voz alta (TTS + overlay) além de, quando o pedido é claro, criar um clipe da Twitch, dar timeout em alguém do chat ou anotar um momento da live com o tempo de live.

## Regras como ficaram no código

1. **Configuração** (`src/config.ts`, `config.example.json`): nova seção `voice` com `enabled` (padrão `true`), `listenAction` (`"Mascote: Ouvir"`), `clipAction` (`"Mascote: Clipe"`), `timeoutActions` (`twitch`/`youtube`/`kick` com `"Mascote: Timeout Twitch"`, `"Mascote: Timeout YouTube"`, `"Mascote: Timeout Kick"`) e `timeoutSeconds` inteiro de 1 a 1209600 (padrão 600). Erros de validação citam `voice.<campo>`; `timeoutActions` é mesclado por plataforma como `streamerbot.replyActions`.
2. **Usuários recentes** (`src/chatters.ts`, `src/pipeline.ts`, `src/streamerbot.ts`): anel em memória com os últimos 50 usuários distintos (deduplicados por `plataforma + userId`, mais recente primeiro). O `ChatMessage` ganhou `login?: string` (Twitch: `message.username`). O pipeline registra todo autor de mensagem recebida, com ou sem gatilho e mesmo descartada por mudo/fila/moderação, excluindo o bot, os usuários ignorados e a plataforma `teste`. `resolve(query)` normaliza (minúsculas, sem acento, só `[a-z0-9]`), aceita nome ou login exato, depois substring única em qualquer direção; mais de um resultado devolve `{ ok: false, motivo: "ambiguo", opcoes: [até 3 nomes] }`, nenhum devolve `motivo: "nao_encontrado"`. Broadcaster, moderador, bot (`bot.name`) e `bot.ignoreUsers` devolvem `motivo: "protegido"`.
3. **Início da live** (`src/live-start.ts`): guarda o início conhecido em `anotacoes/.inicio-live.json` (SO ao lado do `config.json`, no `.gitignore`), ignora valor inválido ou com mais de 48 h e formata o tempo como `HH:MM:SS`. O app liga `Twitch.StreamOnline` (`data.startedAt`) e `YouTube.BroadcastStarted` (`data.broadcast.actualStartTime`) a `set` e `Twitch.StreamOffline` a `clear`.
4. **LLM com ferramentas** (`src/llm.ts`): `createLlm` ganhou `chat(messages, tools?)`, que devolve `{ content: string | null, toolCalls: { id, name, arguments }[] }`, reaproveitando URL, cabeçalhos, timeout e remoção de `<think>`. Só envia `tools` quando há definições; argumentos que não são um objeto JSON válido, chamada sem nome ou sem id são ignoradas e registradas no log. `ask` continua igual e **não** envia `tools` — o chat nunca chega ao caminho das ferramentas.
5. **Ferramentas** (`src/tools.ts`): três definições em português, com descrições que só autorizam uso em pedido claro:
   - `criar_clipe { titulo? }` (≤ 100, padrão `Momento da live`): chama `doAction(voice.clipAction, { title }, { customEventResponse: true })`; sucesso só com `createClipSuccess` verdadeiro (`true`, `"True"` ou `"true"`) e `createClipUrl` `https://` em `customEventResponseArgs`. No sucesso manda `Clipe: <url>` ao chat pela ação `streamerbot.replyActions.twitch`; falha, timeout ou resposta ausente devolvem `{ ok: false }` sem postar nada.
   - `dar_timeout { usuario, segundos?, motivo? }`: resolve o usuário em `chatters`; duração vinda de número positivo é truncada e limitada a 1–1209600, e `0`, negativa ou inválida vira `voice.timeoutSeconds` (nunca 0, que seria banimento permanente); motivo padrão `Pedido do streamer` (≤ 200). Chama `doAction(voice.timeoutActions[plataforma], { user: login ?? nome, duration, reason })`; erro de plataforma, ambíguo, não encontrado ou protegido não chamam ação.
   - `anotar_momento { nota? }` (≤ 200, CR/LF viram espaço, vazia vira `-`): acrescenta `HH:MM:SS | live 01:23:45 | <nota>` (ou `live ?`) em `anotacoes/<AAAA-MM-DD>.txt` e devolve `{ ok: true, arquivo, live }`.
6. **Orquestrador** (`src/voice.ts`): trava de um comando por vez (`start` devolve `null` se ocupado). Chamada 1 ao LLM com as três ferramentas; prompt de sistema = persona + linha em branco + regras fixas da voz (regras por último, nunca revelar, tag de expressão, até 2 frases, reação em `content` ao chamar ferramenta); mensagem do usuário = transcrição + bloco com os usuários recentes do chat. Com chamada de ferramenta: fala `content` (ou reação fixa por ferramenta: `criar_clipe` → `"[feliz] Já tô clipando!"`, `dar_timeout` → `"[bravo] Deixa comigo!"`, `anotar_momento` → `"[feliz] Anotando!"`) **antes** de executar; executa **só a primeira** chamada (extras ignoradas e registradas); chamada 2 ao LLM sem `tools` com a chamada do assistente + mensagem `tool` com o JSON do resultado; se falhar ou vier vazia, fala uma linha fixa montada a partir do resultado. Sem ferramenta, fala o `content` como resposta normal. A fala passa pelo mesmo caminho do chat (`pipeline.speak`: TTS quando ligado + mensagem `say` no overlay), sem postar no chat; o registro recebe uma entrada `voice` com a transcrição e o resultado.
7. **Streamer.bot, servidor e app** (`src/streamerbot.ts`, `src/server.ts`, `src/app.ts`, `src/pipeline.ts`):
   - `connectStreamerbot` assina também `Raw.Action` (comparação exata de `data.name` com `voice.listenAction`, então as próprias ações de resposta não disparam escuta), os eventos de início/fim de live e ganhou `doAction(name, args, options?)` com `customEventResponse`.
   - O servidor reconhece `/ws?client=panel` e guarda os sockets do painel em ordem de conexão; `listen()` manda `{"type":"listen"}` só para o painel aberto mais recente (e cai para o anterior se ele fechou); `broadcast` continua indo só para os overlays. Conexões sem `client=panel` (ou com outro valor) continuam como antes, e a mensagem `appearance` inicial segue igual.
   - `POST /api/voice` (rota administrativa, mesmos guardas de `/api/persona`, `404` quando `voice.enabled === false` ou sem admin): `{ text }` aparado de 1 a 500 caracteres, senão `400`; `202 {"ok": true}` imediato com processamento assíncrono; `409 {"error": ...}` se já houver comando em andamento.
   - `POST /api/voice/listening { on: boolean }` → `200 {"ok": true}` e transmite `{ "type": "listening", "on": ... }` aos overlays.
   - O app liga tudo: `chatters` no pipeline, `tools` com `doAction`/post no chat/notas, `voice` com `pipeline.speak` e `pipeline.record("voice", ...)`, `liveStart` nos eventos de live, `onListen` no `server.listen()`.
8. **Painel e overlay** (`overlay/panel.html`, `overlay/src/panel.ts`, `overlay/src/overlay.ts`, `overlay/index.html`, `overlay/style.css`): o painel abre WebSocket em `/ws?client=panel` com reconexão, e ao receber `listen` (ou ao clicar em **Ouvir agora**) usa `SpeechRecognition`/`webkitSpeechRecognition` com `lang = "pt-BR"`, `interimResults = false`, `continuous = false`, uma fala só. Ao ouvir, envia `POST /api/voice`; ao começar/terminar, avisa `POST /api/voice/listening`. Status, transcrição, resultado e erros (`not-allowed`, `no-speech`, microfone ausente, navegador sem suporte) vão para a tela com `textContent`. O formulário ganhou o fieldset **Comandos de voz** e o painel tem o cartão **Comando de voz** fora do formulário. O overlay ganhou o selo de microfone ao lado do mascote enquanto `listening.on` é verdadeiro (funciona nos dois lados do balão). A página temporária `overlay/teste-voz.html` e as duas linhas dela no `iniciar.bat` foram removidas (mantendo CRLF).

## Por que assim

- **Atalho via `Raw.Action` com uma ação vazia**: não precisa de plugin nem de código C#; o Streamer.bot já entrega o nome da ação, e a comparação exata evita que as ações de resposta disparem escuta.
- **Web Speech no painel em vez de no overlay**: o overlay fica no OBS e pode não ter microfone; o painel aberto no Chrome tem permissão de microfone e já está na mesma máquina. Só o painel mais recente escuta para não duplicar comandos.
- **Ferramentas só na voz**: manter o chat longe de `tools` impede que uma mensagem de espectador provoque clipe, timeout ou nota; o prompt de sistema da voz repete a regra e o modelo só chama ferramenta em pedido claro.
- **Uma ferramenta por comando**: reduz o estrago de uma interpretação errada e mantém a resposta curta (~2 chamadas de LLM).
- **Reação antes de executar**: o clipe pode levar alguns segundos; falar primeiro mantém a live viva. A reação fixa existe porque o modelo real devolveu `content: null` em alguns pedidos de timeout.
- **Timeout com piso**: `segundos: 0` na Twitch significa banimento permanente; qualquer valor ≤ 0 ou inválido cai no padrão configurado.
- **Persistência do início da live**: um reinício no meio da live não perde o tempo já acumulado, e a regra de 48 h evita herdar um início velho.

## Consequências

- É preciso criar as ações no Streamer.bot com os nomes configurados (ou ajustá-los no painel). Sem elas, o atalho não ouve e as ações falham com uma fala de erro.
- O painel precisa ficar aberto no Chrome (minimizado serve) com permissão de microfone; em outro navegador ou sem permissão, a escuta avisa o erro no painel.
- O reconhecimento de voz é feito pelo Web Speech do Chrome, e o áudio do microfone é processado pelo navegador/serviço por trás dele; o caminho de ferramentas continua dependendo do LLM configurado, que recebe a transcrição e os nomes recentes do chat.
- O selo de microfone só aparece no overlay ligado ao servidor; o overlay e o painel precisam estar na mesma instância do app.
- Os nomes exatos das sub-ações do Streamer.bot, de `%title%`, `%user%`, `%duration%`, `%reason%` e de `%sbClientResponse%`/Use Args não foram testados contra um Streamer.bot real (ver README, "A confirmar").

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Limite da transcrição | 500 caracteres | Validação de `/api/voice` em `src/server.ts` | Se comandos mais longos forem comuns |
| Timeout padrão | 600 s (1–1209600) | `voice.timeoutSeconds` em `src/config.ts` e painel | Se o streamer quiser outro padrão |
| Usuários recentes | 50 | `createChatters` em `src/chatters.ts` | Se listas maiores ajudarem a achar quem falou |
| Idade do início da live | 48 h | `MAX_AGE_MS` em `src/live-start.ts` | Se lives muito longas passarem disso |
| Título/motivo/nota | 100/200/200 caracteres | `MAX_CLIP_TITLE`, `MAX_TIMEOUT_REASON`, `MAX_NOTE` em `src/tools.ts` | Se os limites das plataformas mudarem |
| Pasta das notas | `anotacoes/` | `ANOTACOES_DIR` em `src/app.ts` e `.gitignore` | Se o local mudar |
