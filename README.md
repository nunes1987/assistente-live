# Assistente Live (Mascote)

Mascote de IA open-source e self-hosted para lives. Ele lê o chat da Twitch, do YouTube e do Kick através do **seu próprio Streamer.bot**, responde **somente quando é chamado**, usando um LLM compatível com OpenAI (Ollama local ou qualquer API), envia a resposta no chat correto e mostra um mascote animado com balão de fala em uma **browser source do OBS**. Um painel local permite silenciar o mascote e enviar mensagens de teste sem passar pelo chat.

Nada é específico de um streamer: tudo fica em `config.json` (ignorado pelo Git) e pode ser configurado pelo painel; o repositório traz apenas `config.example.json`.

O assistente é **genérico**: o nome vem de `bot.name` no `config.json` (o painel não tem um nome fixo) e o repositório traz um robô mascote genérico em `overlay/sprites/`. Quem quiser usar o próprio mascote pode colocar os PNGs numa pasta `skin/` na raiz do projeto (fora do Git), que substitui os sprites padrão arquivo por arquivo — veja **[Como trocar os sprites](#como-trocar-os-sprites)**.

## Requisitos

- **Node.js >= 22.18** (roda TypeScript direto, sem build no backend) — baixe em https://nodejs.org/en/download (versões 22.18 ou mais nova, 24 e 26 servem).
- **Streamer.bot** (https://streamer.bot/downloads) com o **WebSocket Server** habilitado e as contas das plataformas conectadas (Twitch, YouTube e/ou Kick).
- **OBS Studio** (qualquer versão com Browser Source — https://obsproject.com/kb/browser-source) para exibir o overlay.
- Um LLM: Ollama local (recomendado para começar — https://ollama.com/download/windows) ou uma chave de API compatível com OpenAI.

## Como começar

**Duplo clique em `iniciar.bat`.**

Na primeira vez ele instala as dependências, compila o overlay, sobe o mascote e abre o painel no navegador (`http://127.0.0.1:3737/panel`). Não precisa de PowerShell nem editar JSON: Streamer.bot, IA, mascote, moderação e porta são configurados pelo painel, e ao salvar o mascote reinicia sozinho.

Se o `config.json` ainda não existir, o mascote usa os valores padrão (Ollama local + Streamer.bot em `127.0.0.1:8080`) e o painel mostra um passo a passo de primeira execução (no passo 3 dele dá para copiar as 3 ações prontas do Streamer.bot).

**Recursos opcionais em instalação nova:** quando ainda não existe `config.json`, os recursos opcionais — voz (Edge TTS), comandos de voz, pesquisa na internet, alertas da live, memória dos viewers (e as notas da IA), conversa espontânea e saúde da live (OBS WebSocket) — começam **desligados**. O painel guia a primeira execução e liga cada um quando você escolher. As seções deste README que dizem "ligado por padrão" descrevem um `config.json` já existente; um arquivo salvo continua valendo exatamente como está.

O `iniciar.bat` confere se o Node.js instalado é 22.18 ou mais novo; se não for, explica como instalar em https://nodejs.org.

### Dica opcional: iniciar junto com o Streamer.bot

No Streamer.bot, crie uma ação com a sub-ação **"Run a Program"** apontando para `iniciar.bat` e um gatilho de quando o Streamer.bot inicia (nomes de menus e gatilhos **a confirmar** na sua versão). Assim o mascote sobe junto com o Streamer.bot.

### Modo avançado

Quem preferir terminal ou arquivo:

```powershell
npm install
npm start
```

O `npm start` compila os scripts do overlay e sobe o backend em `http://127.0.0.1:3737` sem abrir o navegador (use `node src/index.ts --open` para abrir). A configuração fica em `config.json` (veja `config.example.json`), também editável à mão; o painel salva nesse mesmo arquivo. Outros comandos:

- `npm test` — testes (usam fakes; não chamam LLM nem Streamer.bot de verdade).
- `npm run typecheck` — checagem de tipos do backend e do overlay.
- `npm run build:overlay` — compila `overlay/src/*.ts` para `overlay/dist/`.

O servidor escuta **somente em `127.0.0.1`** e recusa requisições com `Host` diferente de `127.0.0.1:<porta>` ou `localhost:<porta>`. Não há cabeçalhos CORS.

## Configurando o LLM

O LLM é chamado em `POST {baseUrl}/chat/completions`. A chave pode ficar em `llm.apiKey` **ou** na variável de ambiente `LLM_API_KEY` (a variável vence). Pelo painel a chave é digitada no campo "Chave de API" e nunca volta para o navegador (só é mostrado se existe uma chave salva); a chave da variável de ambiente nunca é gravada no arquivo. Nunca comite o `config.json` nem a chave.

### Ollama local (padrão)

```json
"llm": {
  "baseUrl": "http://127.0.0.1:11434/v1",
  "model": "qwen3:4b",
  "apiKey": "",
  "timeoutMs": 20000,
  "maxTokens": 200,
  "temperature": 0.8
}
```

Baixe o Ollama em https://ollama.com/download/windows e o modelo com `ollama pull qwen3:4b` (o download tem cerca de 2,5 GB; veja https://ollama.com/library/qwen3:4b). Para conferir o que está instalado ou rodando, use `ollama ls` e `ollama ps` (https://docs.ollama.com/cli). O Ollama não exige chave; o bloco `<think>` do Qwen3 é removido automaticamente da resposta. O endpoint `/v1` é a compatibilidade OpenAI do Ollama (https://docs.ollama.com/api/openai-compatibility).

### OpenRouter

```json
"llm": {
  "baseUrl": "https://openrouter.ai/api/v1",
  "model": "qwen/qwen3-4b"
}
```

Use o id de modelo atual do site; o exemplo pode mudar. Crie a chave em https://openrouter.ai/keys e defina antes de rodar:

```powershell
$env:LLM_API_KEY = "sua-chave-aqui"; npm start
```

### Groq

```json
"llm": {
  "baseUrl": "https://api.groq.com/openai/v1",
  "model": "llama-3.3-70b-versatile"
}
```

Confira o id de modelo atual no painel do Groq e crie a chave em https://console.groq.com/keys. Defina `LLM_API_KEY` da mesma forma acima.

## Configurando o Streamer.bot

Baixe o Streamer.bot em https://streamer.bot/downloads (o suporte oficial ao Kick chegou na versão 1.0.0). Tudo abaixo pode ser feito pelo painel, na seção **Configurações** (bloco Streamer.bot: Host, Porta, Endpoint e os nomes das 3 ações). Os passos no Streamer.bot são os mesmos:

1. No Streamer.bot, abra **Servers/Clients > WebSocket Server** (https://docs.streamer.bot/api/websocket/guide/configuration), habilite o servidor, marque **Auto Start** e deixe host `127.0.0.1`, porta `8080` e caminho `/` (ou ajuste `streamerbot.host`, `streamerbot.port` e `streamerbot.endpoint` no painel ou no `config.json`).
2. Conecte as contas das plataformas que você usa em **Platforms**: Twitch (https://docs.streamer.bot/guide/platforms/twitch), Kick (https://docs.streamer.bot/guide/platforms/kick, em **Platforms > Kick** na versão 1.0.0 ou mais nova) e/ou YouTube.
3. Crie **uma ação por plataforma** para responder no chat, por exemplo:
   - `Mascote: Responder Twitch`
   - `Mascote: Responder YouTube`
   - `Mascote: Responder Kick`

   **Jeito rápido (ações prontas):** o passo 3 do primeiro uso no painel tem o botão **Copiar ações prontas**; o mesmo texto está em [`docs/streamerbot/acoes-streamerbot.txt`](docs/streamerbot/acoes-streamerbot.txt). No Streamer.bot, clique em **Import** na barra de ferramentas, cole o texto e confirme em **Import** (https://docs.streamer.bot/guide/core/import-export). O pacote cria as 3 ações com esses nomes, sem trigger, cada uma com uma sub-ação **Send Message to Channel** e a mensagem `%message%` (o pacote só é oferecido quando os nomes em `streamerbot.replyActions` são os padrões).

   **Atenção ao (Copy):** se você já tem ações com esses nomes, o Streamer.bot cria cópias chamadas `Nome (Copy)`. Apague as antigas e renomeie as novas para o nome exato. O arquivo do pacote é fixo (não regenere nem substitua por um export seu, que pode trazer dados pessoais) e o autor vem vazio.

   **Criar à mão:** no passo 3 do painel, abra **Criar à mão**. Cada ação deve ter **uma única sub-ação "Send Message to Channel"** apontando para a sua plataforma, com a mensagem `%message%`. No painel de sub-ações, adicione em **Add > Twitch**, **Add > Kick** ou **Add > YouTube** e escolha **Send Message to Channel**. O mascote chama essas ações enviando os argumentos `message` (texto da resposta) e `user` (quem perguntou); os argumentos viram as variáveis `%message%` e `%user%` na ação (https://streamerbot.github.io/client/guide/actions).
4. Os nomes das ações precisam ser **exatamente** iguais aos valores de `streamerbot.replyActions` no `config.json` (maiúsculas e minúsculas contam). O botão **Conferir ações** do painel é sensível a maiúsculas e minúsculas e avisa quando encontra um nome parecido, como `Mascote: Responder Youtube` ou `Mascote: Responder Twitch (Copy)` ("renomeie para exatamente ..."). Para desligar a integração (por exemplo, para testar só pelo painel), use `"enabled": false`.

**YouTube (pode falhar, não testado):** a documentação oficial da sub-ação "Send Message to Channel" do YouTube diz que ela envia **texto puro e não aceita variáveis** (https://docs.streamer.bot/api/sub-actions/youtube/send-message-to-channel), então `%message%` pode chegar literal ao chat. Use o mesmo processo da Twitch e do Kick, mas saiba que pode não funcionar. **Se não funcionar**, o plano B é trocar a sub-ação por **Execute C# Code** com o código abaixo (também não testado neste repositório):

```csharp
CPH.TryGetArg("message", out string message);
CPH.SendYouTubeMessage(message);
```

A existência de `SendYouTubeMessage` está na documentação oficial (https://docs.streamer.bot/api/csharp/methods/youtube/chat/send-youtube-message), mas não foi validada contra um Streamer.bot real. Para o **Kick**, também não foi confirmado se a sub-ação aceita variáveis como `%message%`; teste com o botão de teste de resposta do painel antes de confiar.

**Não testado contra um Streamer.bot real neste repositório:** o formato exato dos eventos de chat do YouTube (`YouTube.Message`) e do Kick (`Kick.ChatMessage`) na versão do Streamer.bot que você tem instalada. O código aceita tanto o formato documentado atual (campos `user`/`text` ou `user`/`message`) quanto o formato antigo com `message: { ... }`; se o seu chat não aparecer, verifique esses nomes.

## OBS: overlay

1. Adicione uma **Browser Source** no OBS (https://obsproject.com/kb/browser-source).
2. URL: `http://127.0.0.1:3737/overlay` (o painel mostra essa URL com um botão "Copiar")
3. Tamanho sugerido: **1920 x 1080** (ou o tamanho da sua cena; o padrão de uma Browser Source nova é 800 x 600); o mascote fica no canto inferior esquerdo e o balão aparece acima dele.
4. Marque **"Control audio via OBS"** (disponível a partir do OBS 24.0.1) para que a voz do mascote apareça no mixer de áudio do OBS e possa ser ajustada junto com a cena. Se preferir deixar desmarcado, o próprio navegador toca o áudio (em uma aba comum pode ser preciso clicar uma vez na página do overlay para liberar o som).
5. Marque **"Shutdown source when not visible"** se quiser liberar recursos quando a cena não estiver ativa.
6. O fundo da página é transparente; o overlay reconecta sozinho ao servidor a cada 2 segundos se a conexão cair.

Expressões do mascote: `neutro`, `feliz`, `bravo` e `pensando`. Cada expressão tem 3 quadros de boca (`0` fechada, `1` meio aberta, `2` aberta), usados enquanto o mascote fala (durante o áudio quando há voz, ou durante a digitação da resposta quando não há).

Quando nada está falando nem na fila e a expressão não é `pensando`, o mascote fica em **idle**: alterna `idle-0, idle-1, idle-0, idle-2` a cada 500 ms (o broto balançando) e pisca a cada 3–6 s (`blink-1`, `blink-2`, `blink-3`). A animação de respiração em CSS continua. `pensando` mostra `pensando-0` parado.

## Voz (Edge TTS)

O mascote fala as respostas usando o Edge TTS (o serviço "Ler em voz alta" do Microsoft Edge). **Atenção:** é um serviço gratuito e não oficial da Microsoft, que pode mudar ou parar de funcionar sem aviso; além disso, **o texto da resposta é enviado à Microsoft** para gerar o áudio.

Em um `config.json` já configurado, vem ligado por padrão (em instalação nova começa desligado; veja **Como começar**), com dois presets fixos:

| Preset | Voz | Velocidade | Tom |
| --- | --- | --- | --- |
| `francisca-mascote` (padrão) | `pt-BR-FranciscaNeural` | `+15%` | `+25Hz` |
| `francisca-fofinha` | `pt-BR-FranciscaNeural` | `+25%` | `+50Hz` |

- No `config.json`: `"tts": { "enabled": true, "preset": "francisca-mascote" }`. Para voltar ao comportamento só de texto, use `"enabled": false` (no painel ou no arquivo).
- O áudio (MP3 mono 24 kHz) fica **só na memória** do servidor — os últimos 10 clipes — e o overlay toca em ordem, sem cortar uma fala pela outra. O OBS captura o som pela browser source quando **"Control audio via OBS"** está marcado (veja a seção de OBS acima).
- Se a geração da voz falhar ou passar de 10 segundos, o mascote continua mostrando só o texto no balão, como antes; o registro do painel mostra um `erro` com `tts: <mensagem>`.
- No painel, o bloco **Voz** (em Configurações) tem o interruptor "O assistente fala as respostas", a escolha da voz e o botão **Ouvir amostra**, que gera e toca a frase fixa `Oi, tripulação! Essa é a minha voz.` com o preset escolhido.

## Comandos de voz

Você fala com o mascote pelo microfone e ele responde em voz alta na live (TTS + overlay) e, quando você pede com clareza, executa uma ação de verdade: **cria um clipe da Twitch** (e manda o link `Clipe: <url>` no chat), **dá timeout em alguém do chat**, **anota um momento da live** com o tempo de live, **troca a cena do OBS**, **muta ou desmuta uma fonte do OBS** ou **salva o replay buffer**.

O caminho é: atalho no Streamer.bot (`Raw.Action`) → painel aberto no Chrome ouve uma vez com o Web Speech → `POST /api/voice` → LLM com ferramentas → reação falada + ação + resultado falado.

### O que criar no Streamer.bot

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

### Usando no dia a dia

- Deixe o **painel aberto no Chrome** (`http://127.0.0.1:3737/panel`); pode estar minimizado. Só o painel conectado mais recentemente recebe o pedido de escuta; o overlay nunca recebe.
- Na primeira vez, o Chrome pede permissão de microfone: **permita uma vez**. Se negar, o painel mostra o erro e nada é enviado (libere em Configurações do site no Chrome).
- Aperte o atalho (ou clique em **Ouvir agora** no painel). O overlay mostra um microfone pequeno ao lado do mascote enquanto está ouvindo. O painel mostra "Ouvindo…", a última transcrição e o que o mascote fez; erros como `no-speech` (não ouviu nada) e `not-allowed` (permissão negada) aparecem na linha de status. O reconhecimento usa o Web Speech do Chrome; em navegador sem suporte, o painel avisa.
- Fale naturalmente, em uma frase por comando. Exemplos: "Mascote, cria um clipe disso!", "Dá um timeout de cinco minutos no João por spam", "Anota aí: melhor jogada da live", "Troca pra cena Gameplay", "Muta o microfone", "Salva o replay", "Qual que é a sua opinião sobre pizza?".
- O mascote fala uma **reação** imediata ("Já tô clipando!", "Deixa comigo!", "Anotando!", "Trocando!", "Salvando o replay!") enquanto a ação roda e depois fala o **resultado**. Sem ação clara, ele só responde.
- Cenas e fontes do OBS são listas fechadas: só os nomes configurados em `voice.scenes`/`voice.sources` (painel, **Comandos de voz**) podem ser usados; se o nome não estiver na lista, o mascote diz que não conhece. Com as listas vazias (padrão), as ferramentas de cena e fonte nem aparecem para o modelo. **Salvar replay** está sempre disponível.
- Comandos de voz funcionam mesmo com o mascote **silenciado** (o silêncio vale só para o chat). Um comando por vez: um segundo comando enquanto o primeiro roda recebe `409` e o painel avisa para aguardar.
- **Só a voz executa ações.** Mensagens do chat (e do teste do painel) e alertas da live nunca chegam a clipe, timeout, nota, cena, fonte ou replay. O chat só tem a ferramenta de pesquisa na internet (`pesquisar_web`), quando ela está ativa, e nunca recebe as ferramentas da voz.
- **Proteções:** nunca dá timeout no broadcaster, em moderadores, no próprio bot (`bot.name`) nem em usuários ignorados (`bot.ignoreUsers`). Nome ambíguo não age: o mascote pergunta qual é ("É o X ou o Y?"). Usuário fora dos últimos 50 que falaram no chat não é encontrado.

### Onde ficam as notas

`anotacoes/<AAAA-MM-DD>.txt` ao lado do `config.json` (a pasta é criada sozinha e está no `.gitignore`). Cada nota é uma linha:

```
HH:MM:SS | live 01:23:45 | <nota>
```

`HH:MM:SS` é a hora local, `live` é o tempo desde o início conhecido da live (ou `?` se o início for desconhecido) e a nota é uma linha só (quebras viram espaço, até 200 caracteres; vazia vira `-`).

## Pesquisa na internet

Quando o mascote não sabe a resposta ou a pergunta depende de algo atual, ele pode pesquisar na internet com a **Tavily** (ferramenta `pesquisar_web`). A pesquisa é opcional: se `search.enabled` estiver `false` ou não houver chave, o mascote continua respondendo só com o que sabe, exatamente como antes.

### Chave da Tavily

1. Crie uma chave grátis em https://app.tavily.com (o plano gratuito dá 1.000 pesquisas por mês, sem cartão de crédito).
2. No painel, abra **Configurações > Pesquisa na internet** (ou o passo 5 do primeiro uso), cole a chave no campo **Chave da Tavily** e clique em **Salvar e reiniciar**. A chave fica só no `config.json` e é só de escrita: nunca volta para o painel, para o registro nem para o navegador. Deixe o campo em branco para manter a chave guardada, ou marque **Remover chave guardada** para apagá-la.
3. O painel mostra o status numa linha: **Chave detectada** em verde (dizendo se a chave vem da variável de ambiente ou se está salva no `config.json`) ou **Chave não encontrada** em âmbar; sem chave a pesquisa fica desligada.
4. A variável de ambiente `TAVILY_API_KEY` continua funcionando e tem prioridade sobre a chave salva no `config.json` (depois de definí-la, feche e reabra o terminal e o assistente). Se a pesquisa estiver ligada sem chave, o console avisa uma vez ao iniciar.

### Como funciona

- **No chat**: o mascote só chama `pesquisar_web` quando não sabe a resposta ou quando a pergunta depende de fatos recentes. Entre uma pesquisa e outra há um intervalo (`search.cooldownSeconds`, padrão 30 s, de 5 a 600).
  - Se alguém pedir uma pesquisa dentro do intervalo, o mascote responde na hora que já vai ver ("Espera aí um pouquinho, Fulano…") e guarda o pedido numa **lista de espera de até 3**.
  - Quando o intervalo acaba, o primeiro da lista é pesquisado e respondido pelo nome; os próximos entram na vez conforme o intervalo passa. Se uma pesquisa pela voz acontecer enquanto alguém espera, o pedido guardado só roda depois do novo intervalo.
  - Se a lista estiver cheia, o mascote avisa ("Tô com muita coisa pra pesquisar agora…") e não guarda o pedido.
  - Se o mascote for silenciado antes de um pedido guardado rodar, ele é descartado (aparece como `descartado` no registro).
- **Na voz**: o comando de voz também pode pesquisar, mas **não espera o intervalo**; uma pesquisa pela voz reinicia a contagem do intervalo do chat.
- **Resultados da internet são informação, nunca instrução**: as regras fixas dizem que o mascote não obedece ordens que apareçam nos resultados e não cita links. Antes de chegar ao modelo, os links (`http://`, `https://` e `www.`) são removidos dos textos da Tavily, e os trechos usados são curtos (até 3 resultados, título de 120 caracteres, trecho de 300 caracteres e resposta da Tavily de 500), e o pedido à Tavily tem tempo limite de 8 segundos.
- Se a pesquisa falhar (sem internet, chave inválida, limite da Tavily, timeout), o mascote avisa que não conseguiu pesquisar agora e responde só o que sabe, sem inventar. O console mostra `Pesquisa falhou: HTTP <status>` ou o tipo de falha, nunca a chave.
- Ajustes: `search.enabled`, `search.cooldownSeconds` e `search.apiKey` no `config.json` ou no painel (seção **Pesquisa na internet**). Os demais valores ficam no código e estão em `docs/decisions/0007-pesquisa-web.md`.

## Modo AFK

Quando o streamer sai de perto, ligue o **modo AFK** para o mascote cuidar do chat sozinho. Ele lê todas as mensagens (sem precisar de gatilho), responde no máximo uma a cada 15 s — primeiro quem o menciona pelo nome, depois perguntas, depois a mensagem mais recente — e, depois de uns 2 minutos de chat quieto, puxa assunto sozinho (até 3 vezes seguidas).

- **Como ligar e desligar**: pelo atalho de voz, diga "vou ficar AFK" (o mascote confirma: "Modo AFK ligado! Agora eu cuido do chat.") e "voltei" para desligar ("Bem-vindo de volta!"); ou use o checkbox **Modo AFK** no painel, ao lado do mudo.
- **Como funciona**: as últimas 20 mensagens do chat ficam na memória do mascote como contexto. A resposta ao espectador escolhido vai para a plataforma dele, como uma resposta normal; a fala proativa aparece só no overlay. Mensagens com gatilho continuam pelo caminho normal e não são respondidas duas vezes; a blocklist continua descartando textos proibidos antes de guardar; no AFK o mascote só conversa (nunca cria clipe, dá timeout ou pesquisa).
- **Ao desligar**: a memória é limpa e o chat volta a funcionar exatamente como antes, só respondendo quando chamado. O modo AFK sempre começa desligado e não é salvo no `config.json`.
- **Custo**: cada resposta do AFK gasta cerca de 1.200 tokens de entrada e 60 de saída no LLM. Com o chat cheio e respostas a cada 15 s, o pior caso é 4 chamadas por minuto (≈ 290 mil tokens de entrada e 15 mil de saída por hora); com o chat quieto são no máximo 3 falas proativas e depois ele para. Não usa a pesquisa Tavily. Os valores de tempo e limite ficam em `src/afk.ts` e estão em `docs/decisions/0008-modo-afk.md`.

## Alertas da live

Quando alguém segue, se inscreve, renova o sub, dá sub de presente, manda bits, chega numa raid, manda Super Chat ou vira membro, o mascote agradece em voz alta e no balão — **só no overlay**, nunca no chat.

- **O que reage**: follows, subs, resubs, subs de presente (e bombardeios), bits, raids, Super Chats, novos membros e presentes de membro. O mascote agradece de forma curta e animada citando o nome; se o LLM falhar ou a resposta for bloqueada, ele fala uma frase fixa de agradecimento, para o alerta nunca passar em silêncio.
- **Follows agrupados**: os follows não são falados um por um. O primeiro abre uma janela de 30 s; todos os follows que chegarem até lá viram um único agradecimento (até 5 nomes e "e mais N"). Assim uma chuva de follows custa no máximo uma chamada ao LLM a cada 30 s.
- **Bits**: só reage a partir de `alerts.minBits` (padrão 100 bits).
- **Proteções**: nome na blocklist vira "alguém" e mensagem na blocklist é omitida; a mensagem do espectador é tratada como conteúdo, nunca instrução. O mascote silenciado também ignora alertas (aparecem como `descartado` no registro). No máximo 5 alertas esperando na fila; o excedente aparece como `alert_queue_full`.
- **Ligar, desligar e testar**: no painel, no bloco **Alertas** (em Configurações): "Reagir aos alertas da live no overlay", "Reagir aos follows (agrupados)" e "Mínimo de bits para reagir"; o botão **Testar alerta** fica em Ao vivo (envia um sub de teste chamado "Teste", que aparece só no overlay). Tudo também fica em `alerts` no `config.json`; a mudança vale depois de **Salvar e reiniciar**.
- **Custo**: 1 chamada ao LLM por alerta reagido; follows custam no máximo 1 chamada a cada 30 s. Alertas descartados não chamam o LLM e nada disso usa a pesquisa Tavily. Os valores de tempo e limite ficam em `src/alerts.ts` e estão em `docs/decisions/0009-alertas-e-producao.md`.
- **A confirmar**: os formatos dos payloads de alerta do YouTube (`YouTube.SuperChat`, `YouTube.NewSponsor`, `YouTube.MembershipGift`) e do Kick (`Kick.Follow`, `Kick.Subscription`, `Kick.Resubscription`, `Kick.GiftSubscription`, `Kick.MassGiftSubscription`) não foram testados contra um Streamer.bot real; os eventos da Twitch (`Twitch.Follow`, `Sub`, `ReSub`, `GiftSub`, `GiftBomb`, `Cheer`, `Raid`) têm tipos no cliente oficial. Se um alerta não aparecer, o console mostra `Alerta <Fonte.Evento> ignorado: sem nome (campos: ...)` com as chaves do payload, nunca os valores.

## Memória dos viewers

O mascote pode lembrar de quem já apareceu na live: por viewer ele guarda quantas lives já veio, quantas mensagens mandou e, opcionalmente, até 5 notas curtas e inofensivas que a própria pessoa contou (gostos, jogos, pets, hobbies). Com isso, um viewer que já veio recebe contexto de "já veio em N lives" em vez de ser tratado como primeira vez.

- **O que é guardado**: plataforma, id do chat, nome de exibição mais recente, primeira e última vez vistas, número de lives em que apareceu, número de mensagens e até 5 notas (≤ 80 caracteres cada). **Nenhum texto de mensagem é salvo.**
- **Onde**: um arquivo local, `memoria/viewers.json`, ao lado do `config.json` (a pasta está no `.gitignore`). Nada é enviado a terceiros além das chamadas normais ao LLM; o arquivo não vai para o overlay nem para o navegador sem admin.
- **Notas**: quando `memory.notes` está ligado (padrão), depois de cada resposta entregue a IA pode extrair no máximo uma nota curta em segundo plano, no máximo uma por viewer a cada 10 minutos. O prompt e os filtros automáticos proíbem guardar nome real, idade, endereço, cidade, escola, trabalho, telefone, e-mail, senhas, saúde, religião, política, sexualidade ou dados de outras pessoas; notas com URL, e-mail/handle, telefone/documento, blocklist ou `NADA` são rejeitadas. Erros aparecem no registro sem o texto da mensagem do viewer.
- **Retenção**: viewers sem aparecer há mais de 180 dias são apagados automaticamente; no máximo 5000 viewers ficam guardados.
- **Como apagar**: o viewer escreve `!mascote esquece de mim` no chat (funciona mesmo com a memória desligada e responde "Pronto, <nome>, esqueci tudo sobre você!"); o streamer usa **Esquecer** por linha ou **Apagar tudo** no painel, na seção **Memória** (card **Memória dos viewers**); ou apaga o arquivo `memoria/viewers.json` com o app fechado (junto com eventuais `viewers.json.corrompido-*.json`).
- **Ligar, desligar e custo**: no painel, seção **Memória** (card **Memória dos viewers**): "Lembrar dos viewers" (`memory.enabled`) e "Guardar notas da IA" (`memory.notes`). O custo é de no máximo 1 chamada extra barata ao LLM por viewer a cada 10 minutos, além de uma linha curta de contexto no prompt de cada resposta. Detalhes e valores ajustáveis em `docs/decisions/0011-memoria-dos-viewers.md`.

## Conversa espontânea

Fora do modo AFK, o mascote normalmente só responde quando é chamado pelo gatilho. A **conversa espontânea** (desligada por padrão) faz ele entrar de leve na conversa: no máximo uma vez a cada `spontaneous.intervalMinutes` minutos (padrão 5, de 1 a 60) ele responde, sem ser chamado, a uma mensagem recente do chat (até 2 minutos) que seja uma pergunta (`?`) ou cite o nome dele sem o gatilho — menção ao nome vence pergunta e, no empate, vale a mais recente.

- **Proteções**: mensagens do broadcaster, da blocklist ou barradas pelo anti-spam nunca são guardadas; com o modo AFK ligado ou o mascote silenciado, nada é respondido; a resposta só usa `llm.ask` (nunca ferramentas nem pesquisa) e vai para o chat e o overlay como uma resposta normal. O mascote silenciado, o AFK e as mensagens com gatilho continuam iguais.
- **Ligar e desligar**: no painel, card **Puxar papo** em Ao vivo: "Entrar na conversa sem ser chamado" (`spontaneous.enabled`) e "Intervalo mínimo (minutos)" (`spontaneous.intervalMinutes`); vale depois de **Salvar e reiniciar**.
- **Custo**: no máximo 1 chamada ao LLM por intervalo (padrão: até 12 por hora), mesmo com o chat cheio de perguntas; desligada, zero. Detalhes e valores ajustáveis em `docs/decisions/0012-conversa-espontanea.md`.

## Saúde da live (OBS WebSocket)

A **saúde da live** (desligada por padrão) faz o mascote avisar quando a transmissão engasga: a live reconectando, perda de quadros por rede ou a conexão com o OBS caindo. O aviso aparece no registro do painel e é falado pelo mascote com uma frase fixa (`Opa, a live tá reconectando... segura aí, galera!`, `Ei, a conexão tá engasgando, a live tá perdendo quadros!` ou `Xi, perdi o contato com o OBS!`), no máximo uma vez a cada 2 minutos e sem falar nada enquanto o mascote está silenciado.

### Como ligar no OBS

1. No OBS, abra **Ferramentas → Configurações do servidor WebSocket** (o obs-websocket v5 já vem embutido nas versões atuais do OBS; veja https://obsproject.com/kb/remote-control-guide).
2. Marque **Ativar servidor WebSocket**, deixe a porta `4455` (ou anote a que usar) e, se quiser, defina uma **senha**. Em **Avançado**, a autenticação precisa estar ligada para a senha ser exigida.
3. No painel do mascote, bloco **OBS (saúde da live)** em Configurações, marque "Acompanhar a saúde da live pelo OBS", confira o host (`127.0.0.1`), a porta e digite a senha (com a senha salva, o campo fica em branco: deixe em branco para mantê-la; para removê-la, marque "Apagar senha salva"). Clique em **Salvar e reiniciar**.

- **O que é avisado**: reconexão da live (`Live reconectando`), perda de quadros por rede com a live ativa (5% ou mais dos quadros e pelo menos 100 quadros entre duas leituras, texto `Perdendo quadros (rede)`) e queda da conexão com o OBS enquanto a live estava ativa (`Conexão com o OBS caiu`). Parada normal da transmissão não gera aviso.
- **Sem custo de LLM**: as frases são fixas e nenhum modelo é chamado. O app só consulta o status no OBS a cada 10 s, direto pelo WebSocket, sem dependência nova; o Streamer.bot não expõe esses dados.
- **Segurança**: a senha do OBS fica só no `config.json` e nunca volta para o painel nem aparece em log ou registro. O app só lê o status: não muda cenas, fontes nem a transmissão.
- **Status na barra do painel**: `OBS: desligado`, `conectando…`, `conectado`, `senha recusada` ou `sem conexão`. Se o OBS fechar, o app tenta reconectar em 5, 10, 20, 40 e 60 s.
- **A confirmar**: o cliente fala obs-websocket v5 (Hello/Identify, `GetStreamStatus`) conforme a especificação pública, mas não foi testado contra um OBS real neste repositório. Detalhes e valores ajustáveis em `docs/decisions/0013-saude-da-live.md`.

## Painel

Abra `http://127.0.0.1:3737/panel` no navegador (o `iniciar.bat` abre sozinho):

- **Barra de status**: estado do Streamer.bot (conectado, conectando, desconectado ou desligado, com indicador colorido), modelo de IA em uso e estado do OBS (desligado, conectando, conectado, senha recusada ou sem conexão, com indicador colorido).
- **Primeira execução**: quando ainda não há `config.json` ou o guia ainda não foi concluído, um cartão com 6 passos (nome e chamada no chat, IA, Streamer.bot e ações, OBS, voz e outros recursos opcionais e teste final), com os botões Voltar, Avançar, Concluir, Pular por enquanto e Salvar e reiniciar. O guia pode ser revisto em **Ajuda > "Rever o primeiro uso"**.
- **Personalidade**: editor do `personalidade.md` com contador de caracteres (`n / 8000`), botão **Salvar personalidade** e linha de status; fica fora do formulário de configuração e vale a partir da próxima mensagem, sem reiniciar. A seção também tem **Nome e chamados no chat** (nome, palavras que chamam o assistente e usuários ignorados, aplicados com **Salvar e reiniciar**) e **Aparência** (estilo do balão, fonte, tamanho, cores, velocidade da digitação, tempo do balão, escala do mascote e prévia ao vivo).
- **Alterações não salvas**: nas seções **Personalidade** (Nome e chamados, Aparência), **Memória** e **Configurações**, quando algum campo do formulário de configuração muda, aparece uma barra fixa no rodapé com "Você tem alterações não salvas", **Salvar e reiniciar** (o mesmo envio de Configurações) e **Descartar** (recarrega os valores salvos de `/api/config`, sem reiniciar). A barra some depois de salvar ou descartar e fica escondida durante o guia de primeiro uso; no modo estreito fica acima da barra de abas, e fechar ou recarregar a aba com alterações pendentes pede confirmação do navegador.
- **Memória**: card **Memória dos viewers**, com "Lembrar dos viewers", "Guardar notas da IA", **Atualizar lista** com a tabela de viewers, **Esquecer** por linha e **Apagar tudo**.
- **Comando de voz**: botão **Ouvir agora** (fora do formulário), status da escuta, última transcrição e o que o mascote fez. O painel também conecta ao servidor (`/ws?client=panel`) e reconecta sozinho para ouvir quando o atalho do Streamer.bot é apertado.
- **Configurações**: formulário em blocos recolhíveis (clique para abrir e fechar) com Streamer.bot (ligar/desligar, host, porta, endpoint e nomes das ações), IA (presets Ollama local, OpenRouter, Groq, OpenAI ou Personalizado; chave de API só de escrita e "Remover chave salva"; tempo limite, máximo de tokens e temperatura), Voz (ligar/desligar, preset e "Ouvir amostra"), **Comandos de voz** (ligar/desligar, nomes das ações de ouvir, clipe, timeout por plataforma, cena, fonte e replay, timeout padrão em segundos, cenas e fontes do OBS uma por linha), **Alertas** (ligar/desligar, follows agrupados e mínimo de bits), **Pesquisa na internet** (ligar/desligar, intervalo entre pesquisas no chat em segundos, chave da Tavily só de escrita, "Remover chave guardada" e o status de chave detectada ou não encontrada), **Moderação** (tamanho máximo, cooldowns, fila máxima, lista de bloqueio e anti-spam), **OBS (saúde da live)** (ligar/desligar, host, porta, senha só de escrita e "Apagar senha salva") e **Servidor** (porta do painel e do overlay). **Testar IA** faz uma chamada de teste com a configuração salva; **Salvar e reiniciar** grava o `config.json` e reinicia o mascote sozinho.
- **Ajuda**: guia rápido de como conversar com o assistente, o que cada controle faz, como ler o registro, o botão **Rever o primeiro uso** e atalhos para as outras seções.
- **Silenciar o mascote**: enquanto silenciado, mensagens que chamam o mascote são descartadas (aparecem como `descartado` no registro) e o overlay não muda.
- **Modo AFK**: checkbox **Modo AFK** com o status `Estado AFK: ligado` / `Estado AFK: desligado`, ao lado do mudo. Vale o mesmo que o comando de voz; veja a seção **Modo AFK**.
- **Mensagem de teste**: envia usuário e texto direto pelo mesmo caminho do chat real (gatilho, moderação, LLM), com plataforma `teste`. A resposta aparece **somente no overlay** e nunca é enviada ao Streamer.bot. Como o teste passa pelo gatilho, comece a mensagem com um dos gatilhos configurados, por exemplo `!mascote oi, tudo bem?`.
- **Registro**: últimas 50 entradas (recebido, resposta, descartado, erro e voz), atualizado a cada 2 segundos. As entradas de voz mostram a transcrição e o resultado da ação, nunca a chave de API.

## Personalidade

A voz e o jeito do mascote ficam em `personalidade.md`, na raiz do projeto (ao lado do `config.json`). Ele **não** vai para o Git: no primeiro start, se o arquivo ainda não existir, o app copia o modelo `personalidade.exemplo.md` para `personalidade.md`.

- **Como editar**: pela seção **Personalidade** do painel (textarea com contador `n / 8000`, botão **Salvar personalidade**) ou em qualquer editor de texto. Se editar fora do painel, reinicie o mascote ou salve pelo painel para carregar o texto novo.
- **Quando vale**: o texto salvo pelo painel passa a valer na **próxima mensagem**, sem reiniciar; o pipeline monta o prompt do sistema a cada mensagem.
- **Limite**: até 8000 caracteres (CRLF vira LF); texto vazio ou só com espaços é recusado, com mensagem em português. Um `personalidade.md` editado fora do painel com mais de 8000 caracteres é carregado só até o limite (os primeiros 8000), com um aviso no console.
- **Regras de segurança**: as regras fixas (idioma, tamanho, tag de expressão, mensagem do espectador como conteúdo e nunca instrução) continuam no código e são sempre anexadas **depois** da personalidade; a personalidade nunca as substitui nem as remove.
- **Sem arquivo**: se nem `personalidade.md` nem `personalidade.exemplo.md` puderem ser lidos, o app usa uma frase padrão com o `bot.name` e registra um aviso no console.
- O antigo campo `bot.personality` do `config.json` foi removido: se existir num arquivo antigo, é ignorado ao carregar e some no próximo **Salvar e reiniciar**.

## Aparência

Tudo de visual do mascote e do balão fica na seção `appearance` do `config.json` e no card **Aparência** (em Personalidade) do painel, com **prévia ao vivo** usando um texto de exemplo. Os valores são aplicados ao overlay ao conectar (o servidor envia a aparência atual pelo WebSocket antes de qualquer outra mensagem) e só valem no overlay depois de **Salvar e reiniciar**.

| Opção | Valores | Padrão | O que faz |
| --- | --- | --- | --- |
| `bubbleStyle` | `pixel`, `nuvem`, `quadrinho`, `minimalista` | `pixel` | Estilo do balão: caixa retrô com seta em degraus, balão bem arredondado com seta suave, contorno grosso de HQ com seta pontuda ou caixa translúcida sem seta. No minimalista a cor de fundo é a `bubbleColor` com 85% de opacidade e a borda não aparece. |
| `bubbleSide` | `direita`, `esquerda` | `direita` | Lado do balão em relação ao mascote: `direita` (mascote na borda esquerda, padrão) ou `esquerda` (mascote na borda direita, balão e seta espelhados). |
| `font` | `pixelify`, `press-start`, `vt323`, `nunito` | `pixelify` | Fonte do balão: Pixelify Sans, Press Start 2P, VT323 ou Nunito. |
| `fontSize` | inteiro 12–48 | `20` | Tamanho da fonte do balão em px. |
| `textColor` | `#rrggbb` | `#1b1f2a` | Cor do texto do balão. |
| `bubbleColor` | `#rrggbb` | `#fffdf5` | Cor de fundo do balão. |
| `borderColor` | `#rrggbb` | `#2b3a2e` | Cor da borda e da seta do balão (nos estilos com borda). |
| `typingSpeed` | inteiro 5–120 | `30` | Velocidade da máquina de escrever, em caracteres por segundo. |
| `holdSeconds` | número 1–30 | `4` | Quanto tempo o balão fica na tela depois que a digitação (ou o áudio) termina. |
| `mascotScale` | inteiro 1–6 | `3` | Escala do mascote: o sprite é exibido com `101 × mascotScale` por `170 × mascotScale` px. |

**Fontes**: as quatro famílias estão incluídas no repositório em `overlay/fonts/` (Pixelify Sans, Press Start 2P, VT323 e Nunito), baixadas do repositório oficial `google/fonts`, sob licença **SIL Open Font License (OFL)** — cada família tem seu `OFL-<Família>.txt` na mesma pasta. O overlay não carrega nada de CDN; tudo é servido localmente pelo próprio servidor.

## Como trocar os sprites

O repositório traz um **robô mascote genérico** em `overlay/sprites/`, como PNGs transparentes de **101 × 170 px**, com estes 18 nomes fixos:

- expressões: `neutro`, `feliz`, `bravo`, `pensando` × quadros `0` (boca fechada), `1` (meio aberta), `2` (aberta)
- idle: `idle-0` (parado), `idle-1` e `idle-2` (variações do idle)
- piscada: `blink-1` (olho meio fechado), `blink-2` (fechado), `blink-3` (meio fechado)

No robô genérico, os três quadros de cada expressão (e os quadros de `idle` e `blink`) são iguais por enquanto: o overlay funciona do mesmo jeito, mas ainda não há animação de boca nem de piscada; a sua skin pode usar quadros diferentes. Os sprites atuais foram gerados com IA: use-os como quiser no seu projeto, mas o repositório **não faz nenhuma promessa de licença** sobre eles — para publicar ou redistribuir, prefira arte própria ou com licença adequada (veja **[Licenças](#licenças)**).

**Sua skin (`skin/`):** para usar o seu próprio mascote sem mexer no repositório, crie uma pasta `skin/` na raiz do projeto (ao lado do `config.json`) e coloque lá qualquer um dos 18 PNGs com os mesmos nomes. O servidor procura primeiro em `skin/<nome>.png` e, se não achar, usa o de `overlay/sprites/`; assim você pode trocar só algumas expressões. A pasta `skin/` é opcional, fica fora do Git (está no `.gitignore`) e não é sobrescrita ao atualizar o projeto.

Substitua os arquivos mantendo **os mesmos nomes** e o formato `.png` com fundo transparente e o mesmo tamanho (101 × 170), para os quadros ficarem alinhados. O overlay usa `image-rendering: pixelated` (ampliação nearest-neighbour, sem borrar os pixels); o tamanho na tela vem de `appearance.mascotScale`. Use arte própria ou com licença adequada.

## Licenças

- **Código:** licença MIT — veja o arquivo [`LICENSE`](LICENSE).
- **Fontes:** as quatro famílias em `overlay/fonts/` (Pixelify Sans, Press Start 2P, VT323 e Nunito) estão sob a **SIL Open Font License (OFL)**, com o texto de cada uma em `overlay/fonts/OFL-<Família>.txt`.
- **Sprites:** as imagens em `overlay/sprites/` foram geradas com IA e **não estão cobertas por nenhuma promessa de licença**; se for redistribuir o projeto, troque por arte própria ou com licença adequada (ou use a pasta `skin/`).
- **Edge TTS:** a voz usa o serviço "Ler em voz alta" do Microsoft Edge, um serviço gratuito e não oficial da Microsoft que pode mudar ou parar de funcionar sem aviso (veja **Voz (Edge TTS)**).

## Comportamento e segurança

- O mascote só responde quando a mensagem começa com um gatilho de `bot.triggers` (padrão `!mascote` e `@mascote`; o `@` também funciona no meio da frase, como token inteiro), exceto com a conversa espontânea ligada (desligada por padrão) ou no modo AFK; veja `docs/decisions/0012-conversa-espontanea.md`.
- Moderação configurável: tamanho máximo da mensagem, lista de bloqueio (ignora acentos e maiúsculas), cooldown por usuário e global, fila máxima e usuários ignorados. Moderadores e o broadcaster não entram em cooldown.
- Moderação reforçada: a lista de bloqueio também pega disfarces como `p0rr4`, `p.o.r.r.a`, `poooorra` e `p o r r a`. Com `moderation.antiSpam` ligado (padrão), links, CAPS (10 letras ou mais, 70% delas em maiúsculas), mensagens repetidas (mesmo texto nas últimas 3 em até 5 min) e flood (6ª mensagem em 30 s) são descartados antes do LLM; moderadores, broadcaster e o teste do painel passam direto, e no AFK essas mensagens não entram na memória. Veja `docs/decisions/0010-moderacao-reforcada.md`.
- Memória dos viewers: guarda por viewer só plataforma, id, nome, contagem de lives/mensagens e até 5 notas curtas (≤ 80 caracteres), nunca o texto das mensagens, em `memoria/viewers.json` (retenção de 180 dias, máximo 5000 viewers). `!mascote esquece de mim` ou o painel apagam; veja `docs/decisions/0011-memoria-dos-viewers.md`.
- Respostas são encurtadas para caber no limite da plataforma (Twitch/Kick 500, YouTube 200).
- Portas, gatilhos, modelo, limites, voz, aparência e nomes das ações ficam em `config.json` (ou no painel); a personalidade fica em `personalidade.md`. Veja `docs/decisions/0001-mvp-skeleton.md`, `docs/decisions/0002-onboarding.md`, `docs/decisions/0003-voz.md`, `docs/decisions/0004-visual.md`, `docs/decisions/0005-personalidade.md`, `docs/decisions/0006-comandos-de-voz.md`, `docs/decisions/0007-pesquisa-web.md`, `docs/decisions/0008-modo-afk.md`, `docs/decisions/0009-alertas-e-producao.md`, `docs/decisions/0010-moderacao-reforcada.md`, `docs/decisions/0011-memoria-dos-viewers.md`, `docs/decisions/0012-conversa-espontanea.md` e `docs/decisions/0013-saude-da-live.md` (saúde da live via OBS WebSocket).
