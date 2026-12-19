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

Quando nada está falando nem na fila e a expressão não é `pensando`, o mascote fica em **idle**: alterna `idle-0, idle-1, idle-0, idle-2` a cada 500 ms (o broto balançando) e pisca a cada 3–6 s (`blink-1`, `blink-2`, `blink-3`). A animação de respiração em CSS continua. `pensando` mostra `pensando-0` parado.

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
- **Personalidade**: editor do `personalidade.md` com contador de caracteres (`n / 8000`), botão **Salvar personalidade** e linha de status; fica fora do formulário de configuração e vale a partir da próxima mensagem, sem reiniciar.
- **Configuração**: formulário com Streamer.bot, IA (presets Ollama local, OpenRouter, Groq, OpenAI ou Personalizado; chave de API só de escrita; tempo limite, tokens e temperatura), Mascote (nome, gatilhos, usuários ignorados), Voz (ligar/desligar, preset e "Ouvir amostra"), Aparência (estilo do balão, fonte, tamanho, cores, velocidade da digitação, tempo do balão, escala do mascote e prévia ao vivo), Moderação e porta do servidor. **Testar IA** faz uma chamada de teste com a configuração salva; **Salvar e reiniciar** grava o `config.json` e reinicia o mascote sozinho.
- **Silenciar o mascote**: enquanto silenciado, mensagens que chamam o mascote são descartadas (aparecem como `descartado` no registro) e o overlay não muda.
- **Mensagem de teste**: envia usuário e texto direto pelo mesmo caminho do chat real (gatilho, moderação, LLM), com plataforma `teste`. A resposta aparece **somente no overlay** e nunca é enviada ao Streamer.bot. Como o teste passa pelo gatilho, comece a mensagem com um dos gatilhos configurados, por exemplo `!mascote oi, tudo bem?`.
- **Registro**: últimas 50 entradas (recebido, resposta, descartado, erro), atualizado a cada 2 segundos.

## Personalidade

A voz e o jeito do mascote ficam em `personalidade.md`, na raiz do projeto (ao lado do `config.json`). Ele **não** vai para o Git: no primeiro start, se o arquivo ainda não existir, o app copia o modelo `personalidade.exemplo.md` para `personalidade.md`.

- **Como editar**: pela seção **Personalidade** do painel (textarea com contador `n / 8000`, botão **Salvar personalidade**) ou em qualquer editor de texto. Se editar fora do painel, reinicie o mascote ou salve pelo painel para carregar o texto novo.
- **Quando vale**: o texto salvo pelo painel passa a valer na **próxima mensagem**, sem reiniciar; o pipeline monta o prompt do sistema a cada mensagem.
- **Limite**: até 8000 caracteres (CRLF vira LF); texto vazio ou só com espaços é recusado, com mensagem em português. Um `personalidade.md` editado fora do painel com mais de 8000 caracteres é carregado só até o limite (os primeiros 8000), com um aviso no console.
- **Regras de segurança**: as regras fixas (idioma, tamanho, tag de expressão, mensagem do espectador como conteúdo e nunca instrução) continuam no código e são sempre anexadas **depois** da personalidade; a personalidade nunca as substitui nem as remove.
- **Sem arquivo**: se nem `personalidade.md` nem `personalidade.exemplo.md` puderem ser lidos, o app usa uma frase padrão com o `bot.name` e registra um aviso no console.
- O antigo campo `bot.personality` do `config.json` foi removido: se existir num arquivo antigo, é ignorado ao carregar e some no próximo **Salvar e reiniciar**.

## Aparência

Tudo de visual do mascote e do balão fica na seção `appearance` do `config.json` e na seção **Aparência** do painel, com **prévia ao vivo** usando o texto `Oi, tripulação! Eu sou o Bolinha 🌱`. Os valores são aplicados ao overlay ao conectar (o servidor envia a aparência atual pelo WebSocket antes de qualquer outra mensagem) e só valem no overlay depois de **Salvar e reiniciar**.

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

Os sprites ficam em `overlay/sprites/` como PNGs transparentes de **101 × 170 px**, com estes 18 nomes fixos:

- expressões: `neutro`, `feliz`, `bravo`, `pensando` × quadros `0` (boca fechada), `1` (meio aberta), `2` (aberta)
- idle: `idle-0` (parado), `idle-1` (broto para um lado), `idle-2` (broto para o outro lado)
- piscada: `blink-1` (olho meio fechado), `blink-2` (fechado), `blink-3` (meio fechado)

Substitua os arquivos mantendo **os mesmos nomes** e o formato `.png` com fundo transparente e o mesmo tamanho (101 × 170), para os quadros ficarem alinhados. O overlay usa `image-rendering: pixelated` (ampliação nearest-neighbour, sem borrar os pixels); o tamanho na tela vem de `appearance.mascotScale`. Use arte própria ou com licença adequada.

## Comportamento e segurança

- O mascote só responde quando a mensagem começa com um gatilho de `bot.triggers` (padrão `!mascote` e `@mascote`; o `@` também funciona no meio da frase, como token inteiro).
- Moderação configurável: tamanho máximo da mensagem, lista de bloqueio (ignora acentos e maiúsculas), cooldown por usuário e global, fila máxima e usuários ignorados. Moderadores e o broadcaster não entram em cooldown.
- Respostas são encurtadas para caber no limite da plataforma (Twitch/Kick 500, YouTube 200).
- Portas, gatilhos, modelo, limites, voz, aparência e nomes das ações ficam em `config.json` (ou no painel); a personalidade fica em `personalidade.md`. Veja `docs/decisions/0001-mvp-skeleton.md`, `docs/decisions/0002-onboarding.md`, `docs/decisions/0003-voz.md`, `docs/decisions/0004-visual.md` e `docs/decisions/0005-personalidade.md`.
