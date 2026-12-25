[← Voltar ao README](../README.md)

## Configurando

### Requisitos

- **Node.js >= 22.18** (roda TypeScript direto, sem build no backend) — baixe em https://nodejs.org/en/download (versões 22.18 ou mais nova, 24 e 26 servem).
- **Streamer.bot** (https://streamer.bot/downloads) com o **WebSocket Server** habilitado e as contas das plataformas conectadas (Twitch, YouTube e/ou Kick).
- **OBS Studio** (qualquer versão com Browser Source — https://obsproject.com/kb/browser-source) para exibir o overlay.
- Um LLM: Ollama local (recomendado para começar — https://ollama.com/download/windows) ou uma chave de API compatível com OpenAI.

### Como começar

**Duplo clique em `iniciar.bat`.**

Na primeira vez ele instala as dependências, compila o overlay, sobe o mascote e abre o painel no navegador (`http://127.0.0.1:3737/panel`). Não precisa de PowerShell nem editar JSON: Streamer.bot, IA, mascote, moderação e porta são configurados pelo painel, e o que você salva já passa a valer; só mudar a porta do painel reinicia o mascote.

Se o `config.json` ainda não existir, o mascote usa os valores padrão (Ollama local + Streamer.bot em `127.0.0.1:8080`) e o painel mostra um passo a passo de primeira execução (no passo 3 dele dá para copiar as 8 ações prontas do Streamer.bot).

**Recursos opcionais em instalação nova:** quando ainda não existe `config.json`, os recursos opcionais — voz (Edge TTS), comandos de voz, pesquisa na internet, alertas da live, memória dos viewers (e as notas da IA), conversa espontânea e conexão direta com o OBS (saúde da live, cenas, fontes e replay) — começam **desligados**. O painel guia a primeira execução e liga cada um quando você escolher (**Avançar** e **Concluir** salvam). As seções que dizem "ligado por padrão" descrevem um `config.json` já existente; um arquivo salvo continua valendo exatamente como está.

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

### Comportamento e chat

```json
"bot": {
  "behavior": "normal",
  "replyInChat": true,
  "callByName": true
}
```

`behavior` aceita `normal`, `acido` ou `carinhoso`. Os três campos podem ser trocados no painel sem reiniciar; veja [Recursos](recursos.md#conversa-e-comportamento).

**Dica:** para o mascote responder com outra conta, marque **Use Bot Account** na sub-ação "Send Message to Channel" das ações de resposta no Streamer.bot e coloque essa conta em `bot.ignoreUsers`.

### Configurando o LLM

O LLM é chamado em `POST {baseUrl}/chat/completions`. Cada IA salva é um **perfil** em `llm.profiles` (de 1 a 20), e `llm.activeProfile` diz qual está em uso; trocar vale na hora. A chave pode ficar no `apiKey` do perfil **ou** na variável de ambiente `LLM_API_KEY`, que vence e vale **só para o perfil de id `padrao`**. Pelo painel a chave é digitada no campo "Chave de API" e nunca volta para o navegador (só é mostrado se existe uma chave salva); a chave da variável de ambiente nunca é gravada no arquivo. A chave salva vale para o endereço em que foi salva: ao mudar o `baseUrl` sem digitar uma chave nova, ela é apagada, e o `reasoningEffort` do perfil também. Nunca comite o `config.json` nem a chave.

Um arquivo antigo, com `baseUrl`, `model` e `apiKey` direto em `llm`, continua funcionando: vira o perfil `padrao` ("Minha IA") e é regravado no formato novo no próximo salvamento. `timeoutMs`, `maxTokens` e `temperature` valem para todos os perfis.

### Ollama local (padrão)

```json
"llm": {
  "activeProfile": "padrao",
  "profiles": [
    {
      "id": "padrao",
      "name": "Ollama local",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "model": "qwen3:4b"
    }
  ]
}
```

Baixe o Ollama em https://ollama.com/download/windows e o modelo com `ollama pull qwen3:4b` (o download tem cerca de 2,5 GB; veja https://ollama.com/library/qwen3:4b). Para conferir o que está instalado ou rodando, use `ollama ls` e `ollama ps` (https://docs.ollama.com/cli). O Ollama não exige chave; o bloco `<think>` do Qwen3 é removido automaticamente da resposta. O endpoint `/v1` é a compatibilidade OpenAI do Ollama (https://docs.ollama.com/api/openai-compatibility).

### OpenRouter

```json
"llm": {
  "activeProfile": "padrao",
  "profiles": [
    {
      "id": "padrao",
      "name": "OpenRouter",
      "baseUrl": "https://openrouter.ai/api/v1",
      "model": "qwen/qwen3-4b"
    }
  ]
}
```

Use o id de modelo atual do site; o exemplo pode mudar. Crie a chave em https://openrouter.ai/keys e defina antes de rodar:

```powershell
$env:LLM_API_KEY = "sua-chave-aqui"; npm start
```

### Groq

```json
"llm": {
  "activeProfile": "padrao",
  "profiles": [
    {
      "id": "padrao",
      "name": "Groq",
      "baseUrl": "https://api.groq.com/openai/v1",
      "model": "llama-3.3-70b-versatile"
    }
  ]
}
```

Confira o id de modelo atual no painel do Groq e crie a chave em https://console.groq.com/keys. Defina `LLM_API_KEY` da mesma forma acima.

### Configurando o Streamer.bot

Baixe o Streamer.bot em https://streamer.bot/downloads (o suporte oficial ao Kick chegou na versão 1.0.0). Tudo abaixo pode ser feito pelo painel, na seção **Configurações** (bloco Streamer.bot: Host, Porta, Endpoint e os nomes das 3 ações). Os passos no Streamer.bot são os mesmos:

1. No Streamer.bot, abra **Servers/Clients > WebSocket Server** (https://docs.streamer.bot/api/websocket/guide/configuration), habilite o servidor, marque **Auto Start** e deixe host `127.0.0.1`, porta `8080` e caminho `/` (ou ajuste `streamerbot.host`, `streamerbot.port` e `streamerbot.endpoint` no painel ou no `config.json`).
2. Conecte as contas das plataformas que você usa em **Platforms**: Twitch (https://docs.streamer.bot/guide/platforms/twitch), Kick (https://docs.streamer.bot/guide/platforms/kick, em **Platforms > Kick** na versão 1.0.0 ou mais nova) e/ou YouTube.
3. Crie **uma ação por plataforma** para responder no chat, por exemplo:
   - `Mascote: Responder Twitch`
   - `Mascote: Responder YouTube`
   - `Mascote: Responder Kick`

   **Jeito rápido (ações prontas):** o passo 3 do primeiro uso no painel tem o botão **Copiar ações prontas**; o mesmo texto está em [`docs/streamerbot/acoes-streamerbot.txt`](streamerbot/acoes-streamerbot.txt). No Streamer.bot, clique em **Import** na barra de ferramentas, cole o texto e confirme em **Import** (https://docs.streamer.bot/guide/core/import-export). O pacote cria as **8 ações** do grupo `Mascote`: as 3 de resposta (`%message%`), `Mascote: Ouvir` (a única com **trigger** — tecla **F9** — e sem sub-ação), clipe e timeouts (Twitch, YouTube e Kick). Trocar cena, mutar fonte e salvar replay falam direto com o OBS (não precisam de ação no Streamer.bot). O pacote só é oferecido quando os nomes em `streamerbot.replyActions` são os padrões.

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

### A confirmar

- Sub-ação "Send Message to Channel" do YouTube pode não aceitar variáveis (`%message%` literal) — não testado contra um Streamer.bot real.
- Existência de `CPH.SendYouTubeMessage` não validada contra um Streamer.bot real.
- Sub-ação do Kick aceitar variáveis como `%message%` — não confirmado; teste pelo botão de teste do painel.
- Formatos dos eventos de chat `YouTube.Message` e `Kick.ChatMessage` na sua versão do Streamer.bot — não testados neste repositório.
- Nomes de menus e gatilhos do Streamer.bot para iniciar junto com `iniciar.bat` ("Run a Program") — a confirmar na sua versão.
