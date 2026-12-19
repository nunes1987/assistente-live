# Assistente Live (Mascote)

Mascote de IA open-source e self-hosted para lives. Ele lê o chat da Twitch, do YouTube e do Kick através do **seu próprio Streamer.bot**, responde **somente quando é chamado**, usando um LLM compatível com OpenAI (Ollama local ou qualquer API), envia a resposta no chat correto e mostra um mascote animado com balão de fala em uma **browser source do OBS**. Um painel local permite silenciar o mascote e enviar mensagens de teste sem passar pelo chat.

Nada é específico de um streamer: tudo fica em `config.json` (ignorado pelo Git) e pode ser configurado pelo painel; o repositório traz apenas `config.example.json`.

## Requisitos

- **Node.js >= 22.18** (roda TypeScript direto, sem build no backend).
- **Streamer.bot** com o **WebSocket Server** habilitado e as contas das plataformas conectadas (Twitch, YouTube e/ou Kick).
- **OBS Studio** (qualquer versão com Browser Source) para exibir o overlay.
- Um LLM: Ollama local (recomendado para começar) ou uma chave de API compatível com OpenAI.

## Como começar

**Duplo clique em `iniciar.bat`.**

Na primeira vez ele instala as dependências, compila o overlay, sobe o mascote e abre o painel no navegador (`http://127.0.0.1:3737/panel`). Não precisa de PowerShell nem editar JSON: Streamer.bot, IA, mascote, moderação e porta são configurados pelo painel, e ao salvar o mascote reinicia sozinho.

Se o `config.json` ainda não existir, o mascote usa os valores padrão (Ollama local + Streamer.bot em `127.0.0.1:8080`) e o painel mostra um passo a passo de primeira execução.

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

Tudo abaixo pode ser feito pelo painel, na seção **Configuração** (Host, Porta, Endpoint e os nomes das 3 ações). Os passos no Streamer.bot são os mesmos:

1. No Streamer.bot, abra **Servers/Clients > WebSocket Server** (confirme no seu Streamer.bot), habilite o servidor e deixe host `127.0.0.1` e porta `8080` (ou ajuste `streamerbot.host`, `streamerbot.port` e `streamerbot.endpoint` no painel ou no `config.json`).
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
2. URL: `http://127.0.0.1:3737/overlay` (o painel mostra essa URL com um botão "Copiar")
3. Tamanho sugerido: **1920 x 1080** (ou o tamanho da sua cena); o mascote fica no canto inferior esquerdo e o balão aparece acima dele.
4. Marque **"Control audio via OBS"** para que a voz do mascote apareça no mixer de áudio do OBS e possa ser ajustada junto com a cena. Se preferir deixar desmarcado, o próprio navegador toca o áudio (em uma aba comum pode ser preciso clicar uma vez na página do overlay para liberar o som).
5. Marque **"Shutdown source when not visible"** se quiser liberar recursos quando a cena não estiver ativa.
6. O fundo da página é transparente; o overlay reconecta sozinho ao servidor a cada 2 segundos se a conexão cair.

Expressões do mascote: `neutro`, `feliz`, `bravo` e `pensando`. Cada expressão tem 3 quadros de boca (`0` fechada, `1` meio aberta, `2` aberta), usados enquanto o mascote fala (durante o áudio quando há voz, ou durante a digitação da resposta quando não há).

## Voz (Edge TTS)

O mascote fala as respostas usando o Edge TTS (o serviço "Ler em voz alta" do Microsoft Edge). **Atenção:** é um serviço gratuito e não oficial da Microsoft, que pode mudar ou parar de funcionar sem aviso; além disso, **o texto da resposta é enviado à Microsoft** para gerar o áudio.

Vem ligado por padrão, com dois presets fixos:

| Preset | Voz | Velocidade | Tom |
| --- | --- | --- | --- |
| `francisca-mascote` (padrão) | `pt-BR-FranciscaNeural` | `+15%` | `+25Hz` |
| `francisca-fofinha` | `pt-BR-FranciscaNeural` | `+25%` | `+50Hz` |

- No `config.json`: `"tts": { "enabled": true, "preset": "francisca-mascote" }`. Para voltar ao comportamento só de texto, use `"enabled": false` (no painel ou no arquivo).
- O áudio (MP3 mono 24 kHz) fica **só na memória** do servidor — os últimos 10 clipes — e o overlay toca em ordem, sem cortar uma fala pela outra. O OBS captura o som pela browser source quando **"Control audio via OBS"** está marcado (veja a seção de OBS acima).
- Se a geração da voz falhar ou passar de 10 segundos, o mascote continua mostrando só o texto no balão, como antes; o registro do painel mostra um `erro` com `tts: <mensagem>`.
- No painel, a seção **Voz** tem o interruptor "Mascote fala as respostas", a escolha da voz e o botão **Ouvir amostra**, que gera e toca a frase fixa `Oi, tripulação! Essa é a minha voz.` com o preset escolhido.

## Painel

Abra `http://127.0.0.1:3737/panel` no navegador (o `iniciar.bat` abre sozinho):

- **Barra de status**: estado do Streamer.bot (conectado, conectando, desconectado ou desligado, com bolinha colorida) e modelo de IA em uso.
- **Primeira execução**: quando ainda não há `config.json`, um cartão com 3 passos (WebSocket Server do Streamer.bot, as 3 ações de resposta e a URL do overlay para o OBS com botão "Copiar").
- **Configuração**: formulário com Streamer.bot, IA (presets Ollama local, OpenRouter, Groq, OpenAI ou Personalizado; chave de API só de escrita; tempo limite, tokens e temperatura), Mascote (nome, gatilhos, personalidade, usuários ignorados), Voz (ligar/desligar, preset e "Ouvir amostra"), Moderação e porta do servidor. **Testar IA** faz uma chamada de teste com a configuração salva; **Salvar e reiniciar** grava o `config.json` e reinicia o mascote sozinho.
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
- Portas, gatilhos, personalidade, modelo, limites, voz e nomes das ações ficam em `config.json` (ou no painel); veja `docs/decisions/0001-mvp-skeleton.md`, `docs/decisions/0002-onboarding.md` e `docs/decisions/0003-voz.md`.
