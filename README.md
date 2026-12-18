# Assistente Live (Mascote)

Mascote de IA open-source e self-hosted para lives. Ele lê o chat da Twitch, do YouTube e do Kick através do **seu próprio Streamer.bot**, responde **somente quando é chamado**, usando um LLM compatível com OpenAI (Ollama local ou qualquer API), envia a resposta no chat correto e mostra um mascote animado com balão de fala em uma **browser source do OBS**. Um painel local permite silenciar o mascote e enviar mensagens de teste sem passar pelo chat.

Nada é específico de um streamer: tudo fica em `config.json` (ignorado pelo Git), e o repositório traz apenas `config.example.json`.

## Requisitos

- **Node.js >= 22.18** (roda TypeScript direto, sem build no backend).
- **Streamer.bot** com o **WebSocket Server** habilitado e as contas das plataformas conectadas (Twitch, YouTube e/ou Kick).
- **OBS Studio** (qualquer versão com Browser Source) para exibir o overlay.
- Um LLM: Ollama local (recomendado para começar) ou uma chave de API compatível com OpenAI.

## Instalação

```powershell
npm install
Copy-Item config.example.json config.json
```

Edite `config.json` conforme a sua live (o arquivo já vem com valores padrão que funcionam com Ollama + Streamer.bot em `127.0.0.1:8080`).

```powershell
npm start
```

O `npm start` compila os scripts do overlay e sobe o backend em `http://127.0.0.1:3737`. Ele imprime as URLs do overlay e do painel. Outros comandos:

- `npm test` — testes (usam fakes; não chamam LLM nem Streamer.bot de verdade).
- `npm run typecheck` — checagem de tipos do backend e do overlay.
- `npm run build:overlay` — compila `overlay/src/*.ts` para `overlay/dist/`.

O servidor escuta **somente em `127.0.0.1`** e recusa requisições com `Host` diferente de `127.0.0.1:<porta>` ou `localhost:<porta>`. Não há cabeçalhos CORS.

## Configurando o LLM

O LLM é chamado em `POST {baseUrl}/chat/completions`. A chave pode ficar em `llm.apiKey` **ou** na variável de ambiente `LLM_API_KEY` (a variável vence). Nunca comite o `config.json` nem a chave.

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

Baixe o modelo com `ollama pull qwen3:4b`. O Ollama não exige chave; o bloco `<think>` do Qwen3 é removido automaticamente da resposta.

### OpenRouter

```json
"llm": {
  "baseUrl": "https://openrouter.ai/api/v1",
  "model": "qwen/qwen3-4b"
}
```

Use o id de modelo atual do site; o exemplo pode mudar. Defina a chave antes de rodar:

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

Confira o id de modelo atual no painel do Groq. Defina `LLM_API_KEY` da mesma forma acima.

## Configurando o Streamer.bot

1. No Streamer.bot, abra **Servers/Clients > WebSocket Server**, habilite o servidor e deixe host `127.0.0.1` e porta `8080` (ou ajuste `streamerbot.host`, `streamerbot.port` e `streamerbot.endpoint` no `config.json`).
2. Conecte as contas das plataformas que você usa (Twitch, YouTube e/ou Kick) em **Platforms**.
3. Crie **uma ação por plataforma** para responder no chat, por exemplo:
   - `Mascote: Responder Twitch`
   - `Mascote: Responder YouTube`
   - `Mascote: Responder Kick`

   Cada ação deve ter **uma única sub-ação "Send Message"** apontando para a sua plataforma, com a mensagem `%message%`. O mascote chama essas ações enviando os argumentos `message` (texto da resposta) e `user` (quem perguntou).
4. Os nomes das ações precisam ser **exatamente** iguais aos valores de `streamerbot.replyActions` no `config.json`. Para desligar a integração (por exemplo, para testar só pelo painel), use `"enabled": false`.

**A confirmar** (não foi possível testar contra um Streamer.bot real neste repositório): o nome exato da sub-ação "Send Message" na sua versão do Streamer.bot e se `%message%` é o nome do argumento aceito nessa sub-ação; e o formato exato dos eventos de chat do YouTube (`YouTube.Message`) e do Kick (`Kick.ChatMessage`) na versão do Streamer.bot que você tem instalada. O código aceita tanto o formato documentado atual (campos `user`/`text` ou `user`/`message`) quanto o formato antigo com `message: { ... }`; se o seu chat não aparecer, verifique esses nomes.

## OBS: overlay

1. Adicione uma **Browser Source** no OBS.
2. URL: `http://127.0.0.1:3737/overlay`
3. Tamanho sugerido: **1920 x 1080** (ou o tamanho da sua cena); o mascote fica no canto inferior esquerdo e o balão aparece acima dele.
4. Marque **"Shutdown source when not visible"** se quiser liberar recursos quando a cena não estiver ativa, e deixe **"Control audio via OBS"** desmarcado por enquanto — ele será útil nas próximas versões, quando houver voz (TTS); o overlay atual não emite áudio.
5. O fundo da página é transparente; o overlay reconecta sozinho ao servidor a cada 2 segundos se a conexão cair.

Expressões do mascote: `neutro`, `feliz`, `bravo` e `pensando`. Cada expressão tem 3 quadros de boca (`0` fechada, `1` meio aberta, `2` aberta), usados durante a digitação da resposta.

## Painel

Abra `http://127.0.0.1:3737/panel` no navegador:

- **Silenciar o mascote**: enquanto silenciado, mensagens que chamam o mascote são descartadas (aparecem como `descartado` no registro) e o overlay não muda.
- **Mensagem de teste**: envia usuário e texto direto pelo mesmo caminho do chat real (gatilho, moderação, LLM), com plataforma `teste`. A resposta aparece **somente no overlay** e nunca é enviada ao Streamer.bot. Como o teste passa pelo gatilho, comece a mensagem com um dos gatilhos configurados, por exemplo `!mascote oi, tudo bem?`.
- **Registro**: últimas 50 entradas (recebido, resposta, descartado, erro), atualizado a cada 2 segundos.

## Como trocar os sprites

Os sprites ficam em `overlay/sprites/` com os nomes `<expressão>-<quadro>.svg`:

- expressões: `neutro`, `feliz`, `bravo`, `pensando`
- quadros: `0` (boca fechada), `1` (meio aberta), `2` (aberta)

Substitua os 12 arquivos mantendo **os mesmos nomes** e o formato `.svg` (os atuais são 256 x 256, fundo transparente). Os sprites atuais são apenas placeholders simples; use arte própria ou com licença adequada. Se quiser mudar o tamanho na tela, ajuste `.mascot` em `overlay/style.css`.

## Comportamento e segurança

- O mascote só responde quando a mensagem começa com um gatilho de `bot.triggers` (padrão `!mascote` e `@mascote`; o `@` também funciona no meio da frase, como token inteiro).
- Moderação configurável: tamanho máximo da mensagem, lista de bloqueio (ignora acentos e maiúsculas), cooldown por usuário e global, fila máxima e usuários ignorados. Moderadores e o broadcaster não entram em cooldown.
- Respostas são encurtadas para caber no limite da plataforma (Twitch/Kick 500, YouTube 200).
- Portas, gatilhos, personalidade, modelo, limites e nomes das ações ficam em `config.json`; veja `docs/decisions/0001-mvp-skeleton.md`.
