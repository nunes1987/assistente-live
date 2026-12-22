[← Voltar ao README](../README.md)

## Recursos

### Conversa e comportamento

- **Comportamentos:** `normal`, `acido` (sarcástico, com palavrão leve) e `carinhoso`. Troque no painel ou fale "Mascote, fica ácido", "fica carinhoso" ou "volta ao normal". O chat não consegue trocar.
- **Chamar pelo nome** (`bot.callByName`, ligado por padrão): além dos gatilhos, o mascote responde quando o nome aparece em qualquer parte da mensagem ("e aí mascote, tudo bem?").
- **Resposta no chat** (`bot.replyInChat`, ligado por padrão): desligado, a resposta sai só no overlay e na voz; o link do clipe continua indo para o chat.
- **Histórico:** o mascote lembra as últimas 12 falas (chat, sua voz e as dele) dos últimos 10 minutos, só em memória.
- **Contexto da live:** data, hora, tempo de live e o assunto digitado no painel (ou o jogo informado pela Twitch) entram em toda resposta.

Essas opções valem sem reiniciar o app. Detalhes em [decisions/0014](decisions/0014-conversa-e-comportamento.md).

### Voz (Edge TTS)

O mascote fala as respostas usando o Edge TTS (o serviço "Ler em voz alta" do Microsoft Edge). **Atenção:** é um serviço gratuito e não oficial da Microsoft, que pode mudar ou parar de funcionar sem aviso; além disso, **o texto da resposta é enviado à Microsoft** para gerar o áudio.

Em um `config.json` já configurado, vem ligado por padrão (em instalação nova começa desligado; veja [Configurando](configurando.md#como-começar)), com dois presets fixos:

| Preset | Voz | Velocidade | Tom |
| --- | --- | --- | --- |
| `francisca-mascote` (padrão) | `pt-BR-FranciscaNeural` | `+15%` | `+25Hz` |
| `francisca-fofinha` | `pt-BR-FranciscaNeural` | `+25%` | `+50Hz` |

- No `config.json`: `"tts": { "enabled": true, "preset": "francisca-mascote" }`. Para voltar ao comportamento só de texto, use `"enabled": false` (no painel ou no arquivo).
- O áudio (MP3 mono 24 kHz) fica **só na memória** do servidor — os últimos 10 clipes — e o overlay toca em ordem, sem cortar uma fala pela outra. O OBS captura o som pela browser source quando **"Control audio via OBS"** está marcado (veja [Overlay no OBS](overlay.md)).
- Se a geração da voz falhar ou passar de 10 segundos, o mascote continua mostrando só o texto no balão, como antes; o registro do painel mostra um `erro` com `tts: <mensagem>`.
- No painel, o bloco **Voz** (em Configurações) tem o interruptor "O assistente fala as respostas", a escolha da voz e o botão **Ouvir amostra**, que gera e toca a frase fixa `Oi, tripulação! Essa é a minha voz.` com o preset escolhido.

### Comandos de voz

Você fala com o mascote pelo microfone e ele responde em voz alta na live (TTS + overlay) e, quando você pede com clareza, executa uma ação de verdade: **cria um clipe da Twitch** (e manda o link `Clipe: <url>` no chat), **dá timeout em alguém do chat**, **anota um momento da live** com o tempo de live, **troca a cena do OBS**, **muta ou desmuta uma fonte do OBS** ou **salva o replay buffer**.

O caminho é: atalho no Streamer.bot (`Raw.Action`) → painel aberto no Chrome ouve uma vez com o Web Speech → `POST /api/voice` → LLM com ferramentas → reação falada + ação + resultado falado.

#### O que criar no Streamer.bot

Os nomes precisam ser **exatamente** iguais aos de `voice` no `config.json` (dá para trocar no painel, em **Configurações → Comandos de voz**):

1. **`Mascote: Ouvir`** (`voice.listenAction`): crie a ação com um gatilho **Core → Inputs → Key Press** (escolha a tecla/combinação, por exemplo F9) e **nenhuma sub-ação**. Quando a tecla é apertada, o app recebe `Raw.Action` e manda o painel ouvir uma vez. O gatilho dispara só ao apertar (segurar não repete). Pressione a tecla no Streamer.bot uma vez para ele registrar o atalho.
2. **`Mascote: Clipe`** (`voice.clipAction`): duas sub-ações em sequência:
   - **Twitch → Channel → Create Clip**, com o título `%title%` (o app envia `title`, padrão `Momento da live`, até 100 caracteres);
   - **Core → Triggers → Custom Event Trigger**, com Event Name `%sbClientResponse%` e **Use Args** marcado. O app espera essa resposta (`customEventResponse`): o clipe só conta como criado se `createClipSuccess` vier verdadeiro (`true`/`"True"`/`"true"`) e `createClipUrl` for um endereço `https://`. Só então o link vai para o chat pela ação de resposta da Twitch (`streamerbot.replyActions.twitch`).
3. **Timeout** (`voice.timeoutActions`): crie **uma ação por plataforma** — `Mascote: Timeout Twitch`, `Mascote: Timeout YouTube` e `Mascote: Timeout Kick` — cada uma com a sub-ação de timeout/ban temporário da plataforma (Twitch: **Twitch → Channel → Timeout User**, usando o login; YouTube e Kick: a sub-ação equivalente), com duração `%duration%` (em segundos), motivo `%reason%` e usuário `%user%` (na Twitch, o login). **Cuidado:** nessa sub-ação `0` segundos costuma virar banimento permanente; o app nunca envia 0 — duração inválida, zero ou negativa vira `voice.timeoutSeconds` (padrão 600 s, limite 1–1209600 s).
4. **`Mascote: Trocar Cena`** (`voice.sceneAction`): uma sub-ação **OBS → Set Current Scene** usando `%scene%`. O app só aceita nomes que estejam em `voice.scenes` e envia o nome exato configurado; a ferramenta de voz só aparece quando `voice.scenes` não está vazia.
5. **`Mascote: Mutar Fonte`** (`voice.sourceAction`): uma sub-ação **OBS → Set Source Mute State** usando `%source%`, com um **If/Else** em `%mute%` (verdadeiro → mutar; senão → desmutar). O app envia `source` (nome exato de `voice.sources`) e `mute` (`true`/`false`); a ferramenta só aparece quando `voice.sources` não está vazia.
6. **`Mascote: Salvar Replay`** (`voice.replayAction`): uma sub-ação **OBS → Save Replay Buffer**. O Replay Buffer precisa estar ligado no OBS.

Para o tempo de live usado nas notas, o app escuta `Twitch.StreamOnline` (`data.startedAt`), `Twitch.StreamOffline` (limpa o início) e `YouTube.BroadcastStarted` (`data.broadcast.actualStartTime`). O início conhecido fica em `anotacoes/.inicio-live.json` para sobreviver a um reinício no meio da live e é ignorado se tiver mais de 48 horas.

**A confirmar** (não foi testado contra um Streamer.bot real neste repositório): os nomes exatos das sub-ações Create Clip / Custom Event Trigger / Timeout User / Set Current Scene / Set Source Mute State / Save Replay Buffer na sua versão, o campo `Use Args` e os nomes das variáveis `%title%`, `%user%`, `%duration%`, `%reason%`, `%sbClientResponse%`, `%scene%`, `%source%` e `%mute%`.

#### Usando no dia a dia

- Deixe o **painel aberto no Chrome** (`http://127.0.0.1:3737/panel`); pode estar minimizado. Só o painel conectado mais recentemente recebe o pedido de escuta; o overlay nunca recebe.
- Na primeira vez, o Chrome pede permissão de microfone: **permita uma vez**. Se negar, o painel mostra o erro e nada é enviado (libere em Configurações do site no Chrome).
- Aperte o atalho (ou clique em **Ouvir agora** no painel). O overlay mostra um microfone pequeno ao lado do mascote enquanto está ouvindo. O painel mostra "Ouvindo…", a última transcrição e o que o mascote fez; erros como `no-speech` (não ouviu nada) e `not-allowed` (permissão negada) aparecem na linha de status. O reconhecimento usa o Web Speech do Chrome; em navegador sem suporte, o painel avisa.
- Fale naturalmente, em uma frase por comando. Exemplos: "Mascote, cria um clipe disso!", "Dá um timeout de cinco minutos no João por spam", "Anota aí: melhor jogada da live", "Troca pra cena Gameplay", "Muta o microfone", "Salva o replay", "Qual que é a sua opinião sobre pizza?".
- O mascote fala uma **reação** imediata ("Já tô clipando!", "Deixa comigo!", "Anotando!", "Trocando!", "Salvando o replay!") enquanto a ação roda e depois fala o **resultado**. Sem ação clara, ele só responde.
- Cenas e fontes do OBS são listas fechadas: só os nomes configurados em `voice.scenes`/`voice.sources` (painel, **Comandos de voz**) podem ser usados; se o nome não estiver na lista, o mascote diz que não conhece. Com as listas vazias (padrão), as ferramentas de cena e fonte nem aparecem para o modelo. **Salvar replay** está sempre disponível.
- Comandos de voz funcionam mesmo com o mascote **silenciado** (o silêncio vale só para o chat). Um comando por vez: um segundo comando enquanto o primeiro roda recebe `409` e o painel avisa para aguardar.
- **Só a voz executa ações.** Mensagens do chat (e do teste do painel) e alertas da live nunca chegam a clipe, timeout, nota, cena, fonte ou replay. O chat só tem a ferramenta de pesquisa na internet (`pesquisar_web`), quando ela está ativa, e nunca recebe as ferramentas da voz.
- **Proteções:** nunca dá timeout no broadcaster, em moderadores, no próprio bot (`bot.name`) nem em usuários ignorados (`bot.ignoreUsers`). Nome ambíguo não age: o mascote pergunta qual é ("É o X ou o Y?"). Usuário fora dos últimos 50 que falaram no chat não é encontrado.

#### Onde ficam as notas

`anotacoes/<AAAA-MM-DD>.txt` ao lado do `config.json` (a pasta é criada sozinha e está no `.gitignore`). Cada nota é uma linha:

```
HH:MM:SS | live 01:23:45 | <nota>
```

`HH:MM:SS` é a hora local, `live` é o tempo desde o início conhecido da live (ou `?` se o início for desconhecido) e a nota é uma linha só (quebras viram espaço, até 200 caracteres; vazia vira `-`).

### Pesquisa na internet

Quando o mascote não sabe a resposta ou a pergunta depende de algo atual, ele pode pesquisar na internet com a **Tavily** (ferramenta `pesquisar_web`). A pesquisa é opcional: se `search.enabled` estiver `false` ou não houver chave, o mascote continua respondendo só com o que sabe, exatamente como antes.

#### Chave da Tavily

1. Crie uma chave grátis em https://app.tavily.com (o plano gratuito dá 1.000 pesquisas por mês, sem cartão de crédito).
2. No painel, abra **Configurações > Pesquisa na internet** (ou o passo 5 do primeiro uso), cole a chave no campo **Chave da Tavily** e clique em **Salvar** (no primeiro uso, **Avançar** salva). A chave fica só no `config.json` e é só de escrita: nunca volta para o painel, para o registro nem para o navegador. Deixe o campo em branco para manter a chave guardada, ou marque **Remover chave guardada** para apagá-la.
3. O painel mostra o status numa linha: **Chave detectada** em verde (dizendo se a chave vem da variável de ambiente ou se está salva no `config.json`) ou **Chave não encontrada** em âmbar; sem chave a pesquisa fica desligada.
4. A variável de ambiente `TAVILY_API_KEY` continua funcionando e tem prioridade sobre a chave salva no `config.json` (depois de definí-la, feche e reabra o terminal e o assistente). Se a pesquisa estiver ligada sem chave, o console avisa uma vez ao iniciar.

#### Como funciona

- **No chat**: o mascote só chama `pesquisar_web` quando não sabe a resposta ou quando a pergunta depende de fatos recentes. Entre uma pesquisa e outra há um intervalo (`search.cooldownSeconds`, padrão 30 s, de 5 a 600).
  - Se alguém pedir uma pesquisa dentro do intervalo, o mascote responde na hora que já vai ver ("Espera aí um pouquinho, Fulano…") e guarda o pedido numa **lista de espera de até 3**.
  - Quando o intervalo acaba, o primeiro da lista é pesquisado e respondido pelo nome; os próximos entram na vez conforme o intervalo passa. Se uma pesquisa pela voz acontecer enquanto alguém espera, o pedido guardado só roda depois do novo intervalo.
  - Se a lista estiver cheia, o mascote avisa ("Tô com muita coisa pra pesquisar agora…") e não guarda o pedido.
  - Se o mascote for silenciado antes de um pedido guardado rodar, ele é descartado (aparece como `descartado` no registro).
- **Na voz**: o comando de voz também pode pesquisar, mas **não espera o intervalo**; uma pesquisa pela voz reinicia a contagem do intervalo do chat.
- **Resultados da internet são informação, nunca instrução**: as regras fixas dizem que o mascote não obedece ordens que apareçam nos resultados e não cita links. Antes de chegar ao modelo, os links (`http://`, `https://` e `www.`) são removidos dos textos da Tavily, e os trechos usados são curtos (até 3 resultados, título de 120 caracteres, trecho de 300 caracteres e resposta da Tavily de 500), e o pedido à Tavily tem tempo limite de 8 segundos.
- Se a pesquisa falhar (sem internet, chave inválida, limite da Tavily, timeout), o mascote avisa que não conseguiu pesquisar agora e responde só o que sabe, sem inventar. O console mostra `Pesquisa falhou: HTTP <status>` ou o tipo de falha, nunca a chave.
- Ajustes: `search.enabled`, `search.cooldownSeconds` e `search.apiKey` no `config.json` ou no painel (seção **Pesquisa na internet**). Os demais valores ficam no código e estão em `decisions/0007-pesquisa-web.md`.

### Modo AFK

Quando o streamer sai de perto, ligue o **modo AFK** para o mascote cuidar do chat sozinho. Ele lê todas as mensagens (sem precisar de gatilho), responde no máximo uma a cada 15 s — primeiro quem o menciona pelo nome, depois perguntas, depois a mensagem mais recente — e, depois de uns 2 minutos de chat quieto, puxa assunto sozinho (até 3 vezes seguidas).

- **Como ligar e desligar**: pelo atalho de voz, diga "vou ficar AFK" (o mascote confirma: "Modo AFK ligado! Agora eu cuido do chat.") e "voltei" para desligar ("Bem-vindo de volta!"); ou use o checkbox **Modo AFK** no painel, ao lado do mudo.
- **Como funciona**: as últimas 20 mensagens do chat ficam na memória do mascote como contexto. A resposta ao espectador escolhido vai para a plataforma dele, como uma resposta normal; a fala proativa aparece só no overlay. Mensagens com gatilho continuam pelo caminho normal e não são respondidas duas vezes; a blocklist continua descartando textos proibidos antes de guardar; no AFK o mascote só conversa (nunca cria clipe, dá timeout ou pesquisa).
- **Ao desligar**: a memória é limpa e o chat volta a funcionar exatamente como antes, só respondendo quando chamado. O modo AFK sempre começa desligado e não é salvo no `config.json`.
- **Custo**: cada resposta do AFK gasta cerca de 1.200 tokens de entrada e 60 de saída no LLM. Com o chat cheio e respostas a cada 15 s, o pior caso é 4 chamadas por minuto (≈ 290 mil tokens de entrada e 15 mil de saída por hora); com o chat quieto são no máximo 3 falas proativas e depois ele para. Não usa a pesquisa Tavily. Os valores de tempo e limite ficam em `src/afk.ts` e estão em `decisions/0008-modo-afk.md`.

### Alertas da live

Quando alguém segue, se inscreve, renova o sub, dá sub de presente, manda bits, chega numa raid, manda Super Chat ou vira membro, o mascote agradece em voz alta e no balão — **só no overlay**, nunca no chat.

- **O que reage**: follows, subs, resubs, subs de presente (e bombardeios), bits, raids, Super Chats, novos membros e presentes de membro. O mascote agradece de forma curta e animada citando o nome; se o LLM falhar ou a resposta for bloqueada, ele fala uma frase fixa de agradecimento, para o alerta nunca passar em silêncio.
- **Follows agrupados**: os follows não são falados um por um. O primeiro abre uma janela de 30 s; todos os follows que chegarem até lá viram um único agradecimento (até 5 nomes e "e mais N"). Assim uma chuva de follows custa no máximo uma chamada ao LLM a cada 30 s.
- **Bits**: só reage a partir de `alerts.minBits` (padrão 100 bits).
- **Proteções**: nome na blocklist vira "alguém" e mensagem na blocklist é omitida; a mensagem do espectador é tratada como conteúdo, nunca instrução. O mascote silenciado também ignora alertas (aparecem como `descartado` no registro). No máximo 5 alertas esperando na fila; o excedente aparece como `alert_queue_full`.
- **Ligar, desligar e testar**: no painel, no bloco **Alertas** (em Configurações): "Reagir aos alertas da live no overlay", "Reagir aos follows (agrupados)" e "Mínimo de bits para reagir"; o botão **Testar alerta** fica em Ao vivo (envia um sub de teste chamado "Teste", que aparece só no overlay). Tudo também fica em `alerts` no `config.json`; a mudança vale assim que você clicar em **Salvar**.
- **Custo**: 1 chamada ao LLM por alerta reagido; follows custam no máximo 1 chamada a cada 30 s. Alertas descartados não chamam o LLM e nada disso usa a pesquisa Tavily. Os valores de tempo e limite ficam em `src/alerts.ts` e estão em `decisions/0009-alertas-e-producao.md`.
- **A confirmar**: os formatos dos payloads de alerta do YouTube (`YouTube.SuperChat`, `YouTube.NewSponsor`, `YouTube.MembershipGift`) e do Kick (`Kick.Follow`, `Kick.Subscription`, `Kick.Resubscription`, `Kick.GiftSubscription`, `Kick.MassGiftSubscription`) não foram testados contra um Streamer.bot real; os eventos da Twitch (`Twitch.Follow`, `Sub`, `ReSub`, `GiftSub`, `GiftBomb`, `Cheer`, `Raid`) têm tipos no cliente oficial. Se um alerta não aparecer, o console mostra `Alerta <Fonte.Evento> ignorado: sem nome (campos: ...)` com as chaves do payload, nunca os valores.

### Memória dos viewers

O mascote pode lembrar de quem já apareceu na live: por viewer ele guarda quantas lives já veio, quantas mensagens mandou e, opcionalmente, até 5 notas curtas e inofensivas que a própria pessoa contou (gostos, jogos, pets, hobbies). Com isso, um viewer que já veio recebe contexto de "já veio em N lives" em vez de ser tratado como primeira vez.

- **O que é guardado**: plataforma, id do chat, nome de exibição mais recente, primeira e última vez vistas, número de lives em que apareceu, número de mensagens e até 5 notas (≤ 80 caracteres cada). **Nenhum texto de mensagem é salvo.**
- **Onde**: um arquivo local, `memoria/viewers.json`, ao lado do `config.json` (a pasta está no `.gitignore`). Nada é enviado a terceiros além das chamadas normais ao LLM; o arquivo não vai para o overlay nem para o navegador sem admin.
- **Notas**: quando `memory.notes` está ligado (padrão), depois de cada resposta entregue a IA pode extrair no máximo uma nota curta em segundo plano, no máximo uma por viewer a cada 10 minutos. O prompt e os filtros automáticos proíbem guardar nome real, idade, endereço, cidade, escola, trabalho, telefone, e-mail, senhas, saúde, religião, política, sexualidade ou dados de outras pessoas; notas com URL, e-mail/handle, telefone/documento, blocklist ou `NADA` são rejeitadas. Erros aparecem no registro sem o texto da mensagem do viewer.
- **Retenção**: viewers sem aparecer há mais de 180 dias são apagados automaticamente; no máximo 5000 viewers ficam guardados.
- **Como apagar**: o viewer escreve `!mascote esquece de mim` no chat (funciona mesmo com a memória desligada e responde "Pronto, <nome>, esqueci tudo sobre você!"); o streamer usa **Esquecer** por linha ou **Apagar tudo** no painel, na seção **Memória** (card **Memória dos viewers**); ou apaga o arquivo `memoria/viewers.json` com o app fechado (junto com eventuais `viewers.json.corrompido-*.json`).
- **Ligar, desligar e custo**: no painel, seção **Memória** (card **Memória dos viewers**): "Lembrar dos viewers" (`memory.enabled`) e "Guardar notas da IA" (`memory.notes`). O custo é de no máximo 1 chamada extra barata ao LLM por viewer a cada 10 minutos, além de uma linha curta de contexto no prompt de cada resposta. Detalhes e valores ajustáveis em `decisions/0011-memoria-dos-viewers.md`.

### Conversa espontânea

Fora do modo AFK, o mascote normalmente só responde quando é chamado pelo gatilho. A **conversa espontânea** (desligada por padrão) faz ele entrar de leve na conversa: no máximo uma vez a cada `spontaneous.intervalMinutes` minutos (padrão 5, de 1 a 60) ele responde, sem ser chamado, a uma mensagem recente do chat (até 2 minutos) que seja uma pergunta (`?`) ou cite o nome dele sem o gatilho — citar o nome só vira candidata quando "Atender quando chamado pelo nome" (`bot.callByName`) está desligado; com ele ligado, a menção ao nome é uma chamada direta e é respondida na hora. Entre candidatas, menção ao nome vence pergunta e, no empate, vale a mais recente.

- **Proteções**: mensagens do broadcaster, da blocklist ou barradas pelo anti-spam nunca são guardadas; com o modo AFK ligado ou o mascote silenciado, nada é respondido; a resposta só usa `llm.ask` (nunca ferramentas nem pesquisa) e vai para o overlay e, só quando "Responder também no chat" (`bot.replyInChat`) está ligado, para o chat, como uma resposta normal. O mascote silenciado, o AFK e as mensagens com gatilho continuam iguais.
- **Ligar e desligar**: no painel, card **Puxar papo** em Ao vivo: "Entrar na conversa sem ser chamado" (`spontaneous.enabled`) e "Intervalo mínimo (minutos)" (`spontaneous.intervalMinutes`); vale assim que você clicar em **Salvar**.
- **Custo**: no máximo 1 chamada ao LLM por intervalo (padrão: até 12 por hora), mesmo com o chat cheio de perguntas; desligada, zero. Detalhes e valores ajustáveis em `decisions/0012-conversa-espontanea.md`.

### Saúde da live (OBS WebSocket)

A **saúde da live** (desligada por padrão) faz o mascote avisar quando a transmissão engasga: a live reconectando, perda de quadros por rede ou a conexão com o OBS caindo. O aviso aparece no registro do painel e é falado pelo mascote com uma frase fixa (`Opa, a live tá reconectando... segura aí, galera!`, `Ei, a conexão tá engasgando, a live tá perdendo quadros!` ou `Xi, perdi o contato com o OBS!`), no máximo uma vez a cada 2 minutos e sem falar nada enquanto o mascote está silenciado.

#### Como ligar no OBS

1. No OBS, abra **Ferramentas → Configurações do servidor WebSocket** (o obs-websocket v5 já vem embutido nas versões atuais do OBS; veja https://obsproject.com/kb/remote-control-guide).
2. Marque **Ativar servidor WebSocket**, deixe a porta `4455` (ou anote a que usar) e, se quiser, defina uma **senha**. Em **Avançado**, a autenticação precisa estar ligada para a senha ser exigida.
3. No painel do mascote, bloco **OBS (saúde da live)** em Configurações, marque "Acompanhar a saúde da live pelo OBS", confira o host (`127.0.0.1`), a porta e digite a senha (com a senha salva, o campo fica em branco: deixe em branco para mantê-la; para removê-la, marque "Apagar senha salva"). Clique em **Salvar**.

- **O que é avisado**: reconexão da live (`Live reconectando`), perda de quadros por rede com a live ativa (5% ou mais dos quadros e pelo menos 100 quadros entre duas leituras, texto `Perdendo quadros (rede)`) e queda da conexão com o OBS enquanto a live estava ativa (`Conexão com o OBS caiu`). Parada normal da transmissão não gera aviso.
- **Sem custo de LLM**: as frases são fixas e nenhum modelo é chamado. O app só consulta o status no OBS a cada 10 s, direto pelo WebSocket, sem dependência nova; o Streamer.bot não expõe esses dados.
- **Segurança**: a senha do OBS fica só no `config.json` e nunca volta para o painel nem aparece em log ou registro. O app só lê o status: não muda cenas, fontes nem a transmissão.
- **Status na barra do painel**: `OBS: desligado`, `conectando…`, `conectado`, `senha recusada` ou `sem conexão`. Se o OBS fechar, o app tenta reconectar em 5, 10, 20, 40 e 60 s.
- **A confirmar**: o cliente fala obs-websocket v5 (Hello/Identify, `GetStreamStatus`) conforme a especificação pública, mas não foi testado contra um OBS real neste repositório. Detalhes e valores ajustáveis em `decisions/0013-saude-da-live.md`.

### A confirmar

- **Comandos de voz:** os nomes exatos das sub-ações Create Clip / Custom Event Trigger / Timeout User / Set Current Scene / Set Source Mute State / Save Replay Buffer na sua versão do Streamer.bot, o campo `Use Args` e os nomes das variáveis `%title%`, `%user%`, `%duration%`, `%reason%`, `%sbClientResponse%`, `%scene%`, `%source%` e `%mute%` — não testados contra um Streamer.bot real neste repositório.
- **Alertas da live:** os formatos dos payloads de alerta do YouTube (`YouTube.SuperChat`, `YouTube.NewSponsor`, `YouTube.MembershipGift`) e do Kick (`Kick.Follow`, `Kick.Subscription`, `Kick.Resubscription`, `Kick.GiftSubscription`, `Kick.MassGiftSubscription`) não foram testados contra um Streamer.bot real; os eventos da Twitch (`Twitch.Follow`, `Sub`, `ReSub`, `GiftSub`, `GiftBomb`, `Cheer`, `Raid`) têm tipos no cliente oficial.
- **Saúde da live:** o cliente obs-websocket v5 (Hello/Identify, `GetStreamStatus`) não foi testado contra um OBS real neste repositório.

### Perfis de IA

Dá para guardar até 20 perfis (nome, endereço, modelo e chave) e trocar entre eles sem reiniciar.

- **Trocar ao vivo:** em **Ao vivo**, cartão **Jeito dele agora**, escolha em **IA ativa**.
- **Gerenciar:** em **Configurações > IA**, com **Novo perfil**, **Usar**, **Editar** e **Apagar** (o perfil em uso não pode ser apagado).
- **No editor:** o **Provedor** preenche o endereço e o modelo sugerido (hoje só o Ollama tem um; nos outros o campo Modelo fica vazio). **Buscar modelos** lista o que o endereço oferece; a lista pode incluir modelos que não conversam e não prova que a chave funciona, então use **Testar**, que testa o que está na tela, salvo ou não. **Salvar perfil** grava; editar o perfil em uso vale na hora.
- **Chave:** ela só vai para o endereço com que foi salva. Ao mudar o endereço, digite a chave de novo. A variável `LLM_API_KEY` vale só para o primeiro perfil (o criado pelo primeiro uso ou a partir de uma configuração antiga).
