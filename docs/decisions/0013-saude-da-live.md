# 0013 — Saúde da live: o mascote avisa quando a conexão com o OBS cai ou perde quadros

## Contexto

Quando a internet do streamer engasga, a live reconecta ou o OBS perde a conexão, quem está assistindo só percebe pelo vídeo travando. O mascote podia reagir ao chat, aos alertas e à voz, mas não sabia nada sobre a saúde da transmissão. A **saúde da live** (desligada por padrão) faz o app conversar direto com o servidor WebSocket embutido do OBS (obs-websocket v5, porta padrão `4455`) e avisar no painel e em voz alta quando a live reconecta, perde quadros por rede ou o OBS some.

É só um aviso: nada é trocado no OBS, nenhuma cena é alterada e nenhuma chamada ao LLM é feita.

## Regras como ficaram no código

1. **Configuração e segredo** (`src/config.ts`, `config.example.json`, `overlay/panel.html`, `overlay/src/panel.ts`): seção `obs: { enabled: boolean = false, host: texto não vazio = "127.0.0.1", port: inteiro de 1 a 65535 = 4455, password: texto = "" }`. Valores inválidos são recusados com erro citando `obs.enabled`, `obs.host` ou `obs.port`; campos desconhecidos dentro de `obs` são descartados ao salvar; `config.json` antigo sem a seção carrega com os padrões e salva completo. `saveConfig` guarda a `obs.password` que já estava no arquivo quando a senha recebida vem vazia ou ausente, do mesmo jeito que faz com `llm.apiKey`; `POST /api/config` aceita `clearObsPassword?: boolean` (não booleano → 400) que esvazia a senha. `GET /api/config` devolve `obs.password` sempre vazio e `hasObsPassword: boolean`. A senha nunca aparece em log, mensagem de erro, `/api/state` nem no painel; é enviada só ao OBS na autenticação.
2. **Cliente obs-websocket v5** (`src/obs.ts`, sem dependência nova): usa o `WebSocket` global do Node e `node:crypto`. Fala JSON sobre `ws://<host>:<port>` com o subprotocolo `obswebsocket.json`. Ao receber `Hello` (op 0) manda `Identify` (op 1) com `rpcVersion: 1` e `eventSubscriptions: 0`; se o `Hello` pedir autenticação e houver senha, manda `authentication = base64(sha256(secret + challenge))`, onde `secret = base64(sha256(password + salt))`. Sem senha configurada, manda sem o bloco de autenticação (o OBS recusa → `auth_failed`). Ao receber `Identified` (op 2) o status vira `ok` e começa a sondagem: a cada 10 s (`OBS_POLL_MS = 10000`) manda `GetStreamStatus` (op 6) com `requestId` crescente. `RequestResponse` (op 7) com `requestStatus.result === true` atualiza a amostra (`outputActive`, `outputReconnecting`, `outputSkippedFrames`, `outputTotalFrames`), ignorando campos com tipo errado e quadros JSON malformados.
3. **Conexão e reconexão** (`src/obs.ts`): estados possíveis `disabled`, `connecting`, `ok`, `auth_failed` e `offline`. Fechamento com código `4009` (senha recusada) vira `auth_failed`, registra `OBS: senha recusada` e não reconecta até `stop()`/`start()`. Qualquer outro fechamento ou erro vira `offline` e reconecta com espera crescente de 5, 10, 20, 40, 60, 60… s (volta a 5 depois de um `Identified`). `stop()` fecha o socket e cancela todos os timers; nada de timer pendente depois disso. Com `obs.enabled = false` o cliente fica `disabled` e não abre socket.
4. **Avisos** (`src/obs.ts`): três tipos, `HealthKind = "reconectando" | "quadros" | "obs_caiu"`. `reconectando`: `outputReconnecting` foi de `false` para `true` (só na transição). `quadros`: com `outputActive`, entre duas amostras seguidas, `dTotal = total - prevTotal` e `dSkipped = skipped - prevSkipped`; se `dTotal >= 100` e `dSkipped / dTotal >= 0.05` (5% ou mais) avisa. Variação negativa (live reiniciou) zera a base sem avisar. `obs_caiu`: o socket fechou (fora de `stop()`) quando a última amostra tinha `outputActive === true`. Parada normal da live (`outputActive` de `true` para `false` sem reconectar) não gera aviso. Intervalo mínimo global de 2 min (`HEALTH_WARN_COOLDOWN_MS = 120000`): um aviso dentro do intervalo não chama `onWarning`, só `onLog`.
5. **App e servidor** (`src/app.ts`, `src/server.ts`): só com `config.obs.enabled` o app cria e inicia o cliente; `stop()` entra no `shutdown()`. `onWarning(kind)` registra no painel (`pipeline.record("error", "saude", "OBS", <texto>)`) sempre e, se o mascote não estiver silenciado, fala a frase fixa com expressão `pensando`. `onLog(text)` também registra no painel e no console. Textos do painel: `Live reconectando`, `Perdendo quadros (rede)` e `Conexão com o OBS caiu`. Frases fixas: `Opa, a live tá reconectando... segura aí, galera!`, `Ei, a conexão tá engasgando, a live tá perdendo quadros!` e `Xi, perdi o contato com o OBS!`. `/api/state` ganha `obs: <status>` (`"disabled"` quando desligado).
6. **Painel** (`overlay/panel.html`, `overlay/src/panel.ts`): a barra de status mostra `OBS: desligado` / `conectando…` / `conectado` / `senha recusada` / `sem conexão` com indicador colorido. O fieldset **OBS (saúde da live)** tem o checkbox para ligar, host, porta, campo de senha `type="password"` com placeholder "deixe em branco para manter" (nunca preenchido), checkbox "Apagar senha salva" (`clearObsPassword`) e o texto de ajuda para habilitar o servidor WebSocket no OBS em Ferramentas → Configurações do servidor WebSocket. Vale depois de **Salvar e reiniciar**.

## Por que direto no OBS

O Streamer.bot, que já entrega o chat e os alertas, **não expõe os dados de transmissão** (se a live está ativa, reconectando ou quantos quadros foram pulados). Quem tem esses números é o próprio OBS, pelo servidor WebSocket embutido (obs-websocket v5). A alternativa seria um plugin ou um script Lua no OBS, que exigiria instalação extra e um canal de volta para o app. Um cliente mínimo do protocolo em `src/obs.ts` usa só o `WebSocket` e o `crypto` que o Node já traz, sem dependência nova, e só faz duas coisas: autenticar e pedir `GetStreamStatus` a cada 10 s.

## Segurança

- **A senha do OBS fica só no `config.json`** (arquivo ignorado pelo Git), como a chave do LLM. O painel e o `GET /api/config` nunca a devolvem: mostram só `hasObsPassword` e o campo de senha vazio; para trocar, digita-se outra; para remover, marca-se "Apagar senha salva".
- Ela é usada apenas para calcular o `authentication` do `Identify`, que é um hash, e trafega somente para o endereço `ws://<host>:<port>` configurado (por padrão `127.0.0.1`, o próprio computador). Nunca vai para log, registro do painel, `/api/state`, erro ou relatório.
- O cliente é **somente leitura de status**: só manda `Identify` e `GetStreamStatus`; não altera cena, fonte, transmissão nem configuração do OBS.
- Texto de chat não participa disso; nenhuma mensagem do chat ou do modelo chega ao cliente do OBS.

## Consequências

- **Sem custo de LLM**: os avisos usam frases fixas; nenhum token é gasto. A única chamada de rede extra é local (o OBS, em geral na própria máquina), uma vez a cada 10 s enquanto a opção está ligada; desligada, nenhuma.
- **No máximo um aviso a cada 2 minutos** no painel e na voz, mesmo que o OBS reconecte várias vezes; os avisos seguintes dentro da janela ficam só no registro do painel.
- **Silenciado continua silencioso**: com o mascote mutado o aviso vai para o painel, mas não é falado. No AFK/durante respostas, a fala entra no mesmo caminho de voz (`pipeline.speak`), com a moderação de saída e o TTS de sempre.
- **Sem OBS ou com a opção desligada** nada muda: status `desligado`, sem conexões, sem erros e sem avisos. Se o OBS não estiver aberto, o status fica `sem conexão` e o cliente tenta de novo em 5, 10, 20, 40, 60 s.
- A senha só é aceita pelo OBS quando o servidor WebSocket está habilitado e com autenticação ligada; o protocolo e os campos usados (`obs-websocket v5`, `GetStreamStatus`) foram implementados a partir da especificação pública e **não foram testados contra um OBS real neste repositório** (os testes usam um socket falso).
- O aviso de quadros dispara a 5% ou mais (`>= 0.05`), inclusivo para bater com o caso de aceitação de 10 quadros pulados em 200 (5%); o texto original da regra dizia "mais de 5%".
- Mudar tempos, limiares ou frases exige editar `src/obs.ts` (ou `src/app.ts` para as frases) e reiniciar.

## Valores ajustáveis

| Valor | Padrão | Onde mudar | Quando revisar |
| --- | --- | --- | --- |
| Ligada/desligada | desligada | `obs.enabled` no painel ou `config.json` | Quando quiser os avisos de saúde da live |
| Host e porta | `127.0.0.1` e `4455` | `obs.host` e `obs.port` no painel ou `config.json` | Se o OBS estiver em outra máquina ou outra porta |
| Senha | vazia | `obs.password` no painel ou `config.json` | Se o servidor WebSocket do OBS exigir autenticação |
| Intervalo da sondagem | 10 s | `OBS_POLL_MS` em `src/obs.ts` | Se os avisos demorarem demais ou a rede pesar |
| Intervalo mínimo entre avisos | 2 min | `HEALTH_WARN_COOLDOWN_MS` em `src/obs.ts` | Se o mascote avisar demais ou de menos |
| Limiar de quadros | 100 quadros e 5% ou mais (`>= 0.05`) | `FRAME_DROP_MIN_DELTA` e `FRAME_DROP_RATIO` em `src/obs.ts` | Se a internet oscilar sem a live realmente travar |
| Espera de reconexão | 5, 10, 20, 40, 60 s | `OBS_RECONNECT_DELAYS_MS` em `src/obs.ts` | Se precisar reconectar mais rápido ou devagar |
