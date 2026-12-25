# 0018 — OBS direto (comandos de produção e descoberta de cenas e fontes)

## Contexto

Antes desta decisão, trocar cena, mutar fonte e salvar replay passavam por 3 ações manuais no Streamer.bot (`voice.sceneAction`, `voice.sourceAction`, `voice.replayAction`), e o cliente `obs-websocket v5` (`src/obs.ts`) só lia `GetStreamStatus`. Quem queria controlar cenas e fontes precisava criar as 3 ações no Streamer.bot e digitar cada nome do OBS à mão no painel.

Como o streamer já roda o OBS Studio, falar direto com o `obs-websocket v5` elimina essas 3 ações manuais, reduz o pacote pronto do Streamer.bot de 11 para 8 ações e permite buscar cenas e fontes reais direto no painel.

## Regras como ficaram no código

1. **Cliente `obs-websocket v5` bidirecional (`src/obs.ts`).** `OBS_REQUEST_TIMEOUT_MS = 5000`. `ObsHealth` ganha:
   - `setScene(sceneName)` → `SetCurrentProgramScene` (`{ sceneName }`);
   - `setInputMute(inputName, muted)` → `SetInputMute` (`{ inputName, inputMuted: muted }`);
   - `saveReplay()` → `SaveReplayBuffer`;
   - `listScenes()` → `GetSceneList` (apara, descarta vazios/inválidos e deduplica mantendo a ordem);
   - `listInputs()` → `GetInputList` (mesma limpeza de `listScenes`).
   Um mapa `pending` indexado por `requestId` resolve/rejeita respostas `op: 7` antes de `handleResponseData`, mantendo o polling de `GetStreamStatus` isolado. Em timeout, desconexão ou `stop()`, todos os pedidos pendentes são rejeitados e seus timers cancelados.
2. **Sem fallback para o Streamer.bot.** `voice.sceneAction`, `voice.sourceAction` e `voice.replayAction` foram removidos de `Voice`, `DEFAULT_CONFIG`, `config.example.json`, do painel e do pacote de ações (agora com 8 ações). Em `mergeRaw` (`src/config.ts`), `voice` é reconstruído só com os 7 campos conhecidos: um `config.json` antigo com as 3 chaves legadas carrega sem erro e as descarta ao salvar.
3. **Lista fechada e visibilidade das ferramentas (`src/tools.ts`, `src/app.ts`).** `ToolDeps.obs` recebe `get obs() { return obs ?? undefined; }`, então ligar/desligar o OBS em Configurações reflete imediatamente sem reiniciar o app.
   - `trocar_cena` aparece só com `deps.obs` presente e `voice.scenes.length > 0`.
   - `mutar_fonte` aparece só com `deps.obs` presente e `voice.sources.length > 0`.
   - `salvar_replay` aparece só com `deps.obs` presente.
   Argumentos (`mutar` booleano e `matchOption` na lista fechada) são validados antes de checar `deps.obs.status() !== "ok"`; com OBS desconectado e argumentos válidos, o retorno é `{ ok: false, motivo: "obs_desconectado" }` sem enviar frame no socket.
4. **Fala de OBS desconectado (`src/voice.ts`).** Para `trocar_cena`, `mutar_fonte` e `salvar_replay`, `fallbackResultLine` devolve `"[pensando] O OBS não está conectado agora."` quando `motivo === "obs_desconectado"`.
5. **Descoberta ao vivo (`src/server.ts`, `src/app.ts`).** `GET /api/obs/resources` (sob a mesma guarda local de `Host`/`Origin` e `admin` de `/api/*`) devolve HTTP `200` com `{ connected, status, scenes, sources, message }`, usando `Promise.all([obs.listScenes(), obs.listInputs()])` quando conectado e mensagens amigáveis em `disabled`, `auth_failed`, `connecting`/`offline` ou erro inesperado.
6. **Seletor no painel e linguagem simples (`overlay/panel.html`, `overlay/src/panel.ts`, `overlay/panel.css`).** Os três campos de ação de OBS saem do painel. O grupo passa a se chamar **OBS** (antes **OBS (saúde da live)**), com rótulo `Conectar ao OBS (saúde da live, cenas, fontes e replay)` e o nome exato do menu do OBS apenas entre parênteses. Em **Comandos de voz**, o botão **Buscar cenas e fontes do OBS** chama `GET /api/obs/resources` e exibe `#obs-picker` com checkboxes e botões **Marcar todas** / **Desmarcar todas** sincronizados com `#voice-scenes` e `#voice-sources` (limite de 30 itens por lista). Quando o campo está vazio, preenche automaticamente até 30 itens e marca alteração não salva (`#unsaved-bar`); quando já tem linhas, preserva o que existe e marca só os itens coincidentes. Alterar campos de conexão do OBS ou recarregar a configuração limpa e esconde `#obs-picker`.
7. **Pacote de 8 ações.** `docs/streamerbot/acoes-streamerbot.txt` e `ONB_ACOES_PRONTAS` (`overlay/src/onboarding-logic.ts`) continuam idênticos byte a byte, com `meta.author === ""` e apenas as 8 ações do Streamer.bot (3 respostas, `Mascote: Ouvir`, clipe e 3 timeouts).

## Por que assim

- Substitui as regras de produção das decisões `0009` e `0013` sem reescrever o histórico delas.
- Manter `deps.obs` sem fallback evita dois caminhos divergentes e configurações ambíguas.
- Manter `voice.scenes`/`voice.sources` como lista fechada protege o streamer contra o modelo trocar uma cena ou mutar uma fonte que não foi autorizada.
- Expor `GET /api/obs/resources` com status HTTP 200 e `connected: false` mantém o fluxo de UI previsível sem tratar OBS fechado como falha HTTP.

## Segurança

- A senha do OBS (`obs.password`) nunca é incluída em erros, logs, respostas de `GET /api/obs/resources` nem no DOM; se `requestStatus.comment` trouxer a senha, cada ocorrência é trocada por `[redigido]`.
- `GET /api/obs/resources` passa pela mesma verificação local de `Host`/`Origin` das demais rotas `/api/*`.
- Nomes de cenas e fontes vindos do OBS são dados externos não confiáveis: `#obs-picker` é montado apenas com `createElement` e `textContent` (zero `innerHTML`) e ignora nomes com mais de 100 caracteres (avisando na linha de status) para não quebrar a validação de `src/config.ts`.
- As listas fechadas (`voice.scenes` e `voice.sources`, máx. 30 itens de até 100 caracteres) continuam impedindo que comandos de voz toquem em itens não autorizados.
- Chat e alertas continuam sem acesso às ferramentas do OBS.

## Consequências

- Quem já usava `sceneAction`/`sourceAction`/`replayAction` no `config.json` não quebra: as chaves são ignoradas e removidas ao salvar.
- Para usar `trocar_cena`, `mutar_fonte` ou `salvar_replay`, é necessário ligar a seção **OBS** no painel (ou `obs.enabled: true` no `config.json`).
- Clipe, timeout, atalho de escuta e respostas no chat continuam no Streamer.bot.
- Os comandos de produção (`SetCurrentProgramScene`, `SetInputMute`, `SaveReplayBuffer`, `GetSceneList`, `GetInputList`) foram testados com dublês em memória; ainda precisam de validação contra um OBS real.

## Padrões ajustáveis

| O que pode ajustar | Padrão | Como mudar | Quando revisar |
| --- | --- | --- | --- |
| Timeout de requisição obs-websocket v5 | `5000 ms` | `OBS_REQUEST_TIMEOUT_MS` em `src/obs.ts` | Se o OBS estiver lento ao salvar replay ou listar fontes |
| Limite de cenas/fontes autorizadas | `30` itens, `100` chars | `MAX_VOICE_LIST_ITEMS` / `MAX_VOICE_LIST_ITEM_CHARS` em `src/config.ts` e `MAX_OBS_PICKER_ITEMS` em `overlay/src/panel.ts` | Se uma live precisar autorizar mais de 30 cenas ou fontes |
| Cenas e fontes permitidas por voz | `[]` (nenhuma) | painel (**Comandos de voz** → **Buscar cenas e fontes do OBS**) ou `voice.scenes`/`voice.sources` | Sempre que criar/renomear cenas ou fontes no OBS |
