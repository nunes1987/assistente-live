<div align="center">

<img src="docs/img/mascote.png" width="120" alt="Mascote">

# Assistente Live (Mascote)

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) [![Node >= 22.18](https://img.shields.io/badge/Node-%3E%3D%2022.18-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/en/download) ![Twitch](https://img.shields.io/badge/Twitch-9146FF.svg?logo=twitch&logoColor=white) ![YouTube](https://img.shields.io/badge/YouTube-FF0000.svg?logo=youtube&logoColor=white) ![Kick](https://img.shields.io/badge/Kick-53FC18.svg?logo=kick&logoColor=black)

Mascote de IA open-source e self-hosted para lives: lê o chat da Twitch, do YouTube e do Kick pelo **seu próprio Streamer.bot**, responde **somente quando é chamado** com um LLM compatível com OpenAI (Ollama local ou qualquer API), envia a resposta no chat correto e mostra um mascote animado com balão de fala em uma **browser source do OBS**.

Um painel local permite silenciar o mascote e enviar mensagens de teste sem passar pelo chat. Nada é específico de um streamer: tudo fica em `config.json` (ignorado pelo Git, configurável pelo painel) e o repositório traz apenas `config.example.json`. O assistente é **genérico** — o nome vem de `bot.name` e os sprites padrão são um robô genérico em `overlay/sprites/`; quem quiser usa o próprio mascote pela pasta `skin/` ([Como trocar os sprites](docs/overlay.md#como-trocar-os-sprites)).

</div>

## Destaques

- **Só responde quando é chamado**: gatilhos configuráveis (`!mascote`, `@mascote`) e resposta no chat da plataforma certa.
- **Qualquer LLM compatível com OpenAI**: Ollama local (padrão), OpenRouter, Groq ou outro endpoint, com vários perfis de IA salvos para trocar ao vivo.
- **Overlay no OBS**: mascote com expressões, balão animado, tema e fontes configuráveis.
- **Fala as respostas**: voz Edge TTS e comandos de voz para clipe, timeout, notas, cenas e fontes do OBS e replay.
- **Entra na conversa**: lembra o papo recente, sabe o jogo e a hora, atende pelo nome e tem modo ácido ou carinhoso.
- **Cuida do chat**: modo AFK, conversa espontânea, alertas da live e memória dos viewers.
- **Pesquisa na internet** com Tavily quando não sabe a resposta.
- **Saúde e controle do OBS** via OBS WebSocket (avisos de rede, trocar cena, mutar fonte e salvar replay).
- **Painel local** para configurar tudo, silenciar e enviar mensagens de teste.

## Como começar

Funciona no **Windows**. Antes, você precisa de:

- **Node.js LTS** (22.18 ou mais novo): baixe o instalador em [nodejs.org](https://nodejs.org/en/download).
- **Streamer.bot** ([downloads](https://streamer.bot/downloads)) e **OBS Studio** ([obsproject.com](https://obsproject.com/download)).
- Uma IA: [Ollama](https://ollama.com/download/windows) ou LM Studio no seu computador, ou uma chave de API na nuvem (o guia ajuda a escolher).
- **Este projeto**: nesta página do GitHub, clique em **Code > Download ZIP** e extraia a pasta (botão direito > **Extrair tudo**); quem usa Git pode fazer `git clone`.

Depois:

1. **Duplo clique em `iniciar.bat`** — na primeira vez instala as dependências, compila o overlay, sobe o mascote e abre o painel em `http://127.0.0.1:3737/panel`.
2. **Configure pelo painel** (Streamer.bot, IA, mascote, moderação e porta); o guia de primeira execução mostra o passo a passo.
3. **Exiba no OBS** — adicione uma Browser Source com `http://127.0.0.1:3737/overlay`; veja [OBS: overlay](docs/overlay.md).

Requisitos, modo avançado e detalhes do Streamer.bot em [Configurando](docs/configurando.md).

## Prints

<img src="docs/img/painel.png" width="45%" alt="Painel"> <img src="docs/img/overlay.png" width="45%" alt="Overlay no OBS">

## Onde me encontrar

[![Twitch](https://img.shields.io/badge/Twitch-jogaizitv-9146FF?logo=twitch&logoColor=white)](https://twitch.tv/jogaizitv)
[![YouTube](https://img.shields.io/badge/YouTube-jogaizitv-FF0000?logo=youtube&logoColor=white)](https://youtube.com/jogaizitv)
[![Kick](https://img.shields.io/badge/Kick-jogaizi-53FC18?logo=kick&logoColor=black)](https://kick.com/jogaizi)
[![X / Twitter](https://img.shields.io/badge/X-caricazizi-000000?logo=x&logoColor=white)](https://x.com/caricazizi)

## Apoie o projeto

Gostou e quer colaborar? Doação pelo [LivePix](https://livepix.gg/jogaizi):

<a href="https://livepix.gg/jogaizi"><img src="docs/img/livepix-qr.png" width="140" alt="QR LivePix — livepix.gg/jogaizi"></a>

## Documentação

- [Configurando](docs/configurando.md) — requisitos, primeiro uso, LLM (Ollama, OpenRouter, Groq) e Streamer.bot.
- [Overlay no OBS](docs/overlay.md) — browser source, expressões, aparência, sprites e fontes.
- [Recursos](docs/recursos.md) — voz, comandos de voz, pesquisa na internet, AFK, alertas, memória, conversa espontânea e saúde da live.
- [Painel](docs/painel.md) — cada seção do painel e a personalidade.
- [Comportamento e segurança](docs/seguranca.md) — gatilhos, moderação, anti-spam, memória e limites.
- [Licenças](docs/seguranca.md#licenças) — código MIT, fontes OFL, sprites e Edge TTS.
- [Decisões](docs/decisions/) — `docs/decisions/0001` a `0018` (registro de cada decisão).
- [Pacote de ações do Streamer.bot](docs/streamerbot/acoes-streamerbot.txt)

**Segurança**: o servidor escuta somente em `127.0.0.1`, recusa `Host` diferente de `127.0.0.1:<porta>`/`localhost:<porta>`, não tem CORS e nunca devolve chaves ao navegador — veja [Comportamento e segurança](docs/seguranca.md).
