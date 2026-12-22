[← Voltar ao README](../README.md)

## Overlay no OBS

1. Adicione uma **Browser Source** no OBS (https://obsproject.com/kb/browser-source).
2. URL: `http://127.0.0.1:3737/overlay` (o painel mostra essa URL com um botão "Copiar").
3. Tamanho sugerido: **1920 x 1080** (ou o tamanho da sua cena; o padrão de uma Browser Source nova é 800 x 600); o mascote fica no canto inferior esquerdo e o balão aparece acima dele.
4. Marque **"Control audio via OBS"** (disponível a partir do OBS 24.0.1) para que a voz do mascote apareça no mixer de áudio do OBS e possa ser ajustada junto com a cena. Se preferir deixar desmarcado, o próprio navegador toca o áudio (em uma aba comum pode ser preciso clicar uma vez na página do overlay para liberar o som).
5. Marque **"Shutdown source when not visible"** se quiser liberar recursos quando a cena não estiver ativa.
6. O fundo da página é transparente; o overlay reconecta sozinho ao servidor a cada 2 segundos se a conexão cair.

Expressões do mascote: `neutro`, `feliz`, `bravo` e `pensando`. Cada expressão tem 3 quadros de boca (`0` fechada, `1` meio aberta, `2` aberta), usados enquanto o mascote fala (durante o áudio quando há voz, ou durante a digitação da resposta quando não há).

Quando nada está falando nem na fila e a expressão não é `pensando`, o mascote fica em **idle**: alterna `idle-0, idle-1, idle-0, idle-2` a cada 500 ms (o broto balançando) e pisca a cada 3–6 s (`blink-1`, `blink-2`, `blink-3`). A animação de respiração em CSS continua. `pensando` mostra `pensando-0` parado.

## Aparência

Tudo de visual do mascote e do balão fica na seção `appearance` do `config.json` e no card **Aparência** (em Personalidade) do painel, com **prévia ao vivo** usando um texto de exemplo. Os valores são aplicados ao overlay ao conectar (o servidor envia a aparência atual pelo WebSocket antes de qualquer outra mensagem) e, ao **Salvar**, o overlay conectado já recebe a aparência nova.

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

No robô genérico, os três quadros de cada expressão (e os quadros de `idle` e `blink`) são iguais por enquanto: o overlay funciona do mesmo jeito, mas ainda não há animação de boca nem de piscada; a sua skin pode usar quadros diferentes. Os sprites atuais foram gerados com IA: use-os como quiser no seu projeto, mas o repositório **não faz nenhuma promessa de licença** sobre eles — para publicar ou redistribuir, prefira arte própria ou com licença adequada (veja [Licenças](seguranca.md#licenças)).

**Sua skin (`skin/`):** para usar o seu próprio mascote sem mexer no repositório, crie uma pasta `skin/` na raiz do projeto (ao lado do `config.json`) e coloque lá qualquer um dos 18 PNGs com os mesmos nomes. O servidor procura primeiro em `skin/<nome>.png` e, se não achar, usa o de `overlay/sprites/`; assim você pode trocar só algumas expressões. A pasta `skin/` é opcional, fica fora do Git (está no `.gitignore`) e não é sobrescrita ao atualizar o projeto.

Substitua os arquivos mantendo **os mesmos nomes** e o formato `.png` com fundo transparente e o mesmo tamanho (101 × 170), para os quadros ficarem alinhados. O overlay usa `image-rendering: pixelated` (ampliação nearest-neighbour, sem borrar os pixels); o tamanho na tela vem de `appearance.mascotScale`. Use arte própria ou com licença adequada.
