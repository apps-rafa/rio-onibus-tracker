# Tô no Ponto

Ônibus e BRT do Rio de Janeiro no mapa, em tempo real e sem anúncios.

Publicado em: **https://rio-onibus-tracker.vercel.app**

## Como funciona

- `public/`: o app (HTML, CSS e JavaScript puros, com Leaflet). Funciona como PWA.
- `api/gps.js`: função serverless que lê o GPS da Prefeitura (GTFS-RT, ônibus e BRT),
  decodifica o protobuf e devolve JSON. Guarda a resposta por 20 segundos.
  - `/api/gps?ativas=1`: quantos veículos cada linha tem na rua.
  - `/api/gps?r=<route_id>,<route_id>`: posição dos veículos dessas linhas (até 20).
- `scripts/build.mjs`: baixa o GTFS da SMTR e gera `public/data/` (lista de linhas,
  trajetos e pontos). Linhas que faltam no GTFS são buscadas em `api.mobilidade.rio`.

`public/data/` não vai para o Git: é gerada a cada build. Para atualizar linhas
e trajetos, basta publicar de novo.

A Vercel publica sozinha tudo o que entra na `main` deste repositório.

## Rodar localmente

Requer Node.js 20 ou mais novo.

```bash
npm install
npm run build
npx vercel dev
```

## Fontes de dados

Dados abertos da SMTR / Prefeitura do Rio:

- GTFS: `https://dados.mobilidade.rio/gtfs/schedule`
- GPS dos ônibus: `https://dados.mobilidade.rio/gtfs/realtime/onibus/vehicle-positions`
- GPS do BRT: `https://dados.mobilidade.rio/gtfs/realtime/brt/vehicle-positions`
- Complemento: `https://api.mobilidade.rio/gtfs/`

## Histórico

Este repositório guardava a primeira versão do app, "Cadê meu busão?" (setembro de 2026).
Ela continua no histórico do Git, no commit `fd0d99b`.

## Avisos de saída e de descida

O botão Avisar cria uma inscrição de notificação no celular e chama `api/aviso.js`. Uma mensagem na Vercel Queues (`aviso-saida`) acompanha o ônibus em `api/acompanha.js` e se reagenda até a hora de sair. Não há banco nem variável de ambiente: o estado viaja na mensagem e cada aviso gera a própria chave. Desligar o aviso cancela a inscrição. O cálculo fica em `public/previsao.js`, usado pelo app e pelo servidor. O aviso de descida usa o mesmo caminho, com `tipo: 'descer'`.

## Meus trajetos e alertas da linha

Os pontos guardados em Para casa e Para o trabalho ficam só no aparelho. O painel da linha mostra buracos (20 min ou mais sem ônibus) e ônibus colados, calculados pela posição de cada um no trajeto.
