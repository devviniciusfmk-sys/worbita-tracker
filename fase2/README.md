# Rastreador — fase 2 exclusivamente fictícia

Skill aplicada: conversion-tracking. Este executável aceita somente IDs de pedido `FIXTURE-` e constantes públicas de autenticação de teste; nunca instalar em endpoint público. Não é um conector de produção homologado pelas plataformas.

## Conteúdo e reprodução

Requer a pasta irmã `../fase1` íntegra, Node.js com suporte a TypeScript erasable (a VPS já executou a fase 1 com Node 22) e PGlite 0.6.0 da fase 1. Não precisa de Supabase, Lovable, conta ou token real. Para resolução explícita na VPS, definir `PGLITE_MODULE=/opt/openbot-rastreador-low-ticket/fase1/node_modules/@electric-sql/pglite/dist/index.js`.

```bash
node --test tests/phase2.test.mjs
TRACKER_DATA=/caminho/novo/isolado/pgdata node src/server.mjs
node tests/http-smoke.mjs
```

Executar a partir desta pasta. Banco obrigatório por `TRACKER_DATA`; usar diretório novo, diferente da fase 1. Portas padrão 18861 (coletor + webhooks), 18862 (LP A), 18863 (LP B), todas vinculadas a 127.0.0.1. Pode mudar a sequência por `TRACKER_PORT`. O teste HTTP acompanha `TRACKER_URL`, padrão http://127.0.0.1:18861. Não abrir firewall, DNS ou proxy. O executor deve usar túnel SSH com host estrito para verificar as URLs.

- `src/normalize.mjs`: autenticação sintética, normalização dos três formatos definidos no plano, valor em centavos, moeda explícita e datas com timezone.
- `src/handler.mjs`: POST /wh-hotmart, /wh-cakto e /wh-kirvano; corpo limitado a 64 KiB, inbox durável antes do HTTP 200.
- `src/store.mjs` e `migrations/001_sales.sql`: pedidos, notificações e inbox privada, RLS por proprietário, atribuição com site + sessão e worker transacional.
- `src/server.mjs`: duas LPs com script da fase 1 e worker a cada 500 ms, sem cron; GET /__evidence somente no loopback.
- `fixtures/sales.mjs`: exemplos explicitamente fictícios e assinaturas de teste.
- `tests/phase2.test.mjs`: 14 casos (15 entradas incluindo pai) de SQL, autenticação, idempotência, isolamento, estornos, RLS e reinício.
- `tests/http-smoke.mjs`: coleta nas duas origens e entrega HTTP dos três webhooks, retries e dois estornos parciais por plataforma.
- `evidence/`: provas locais. Sobrescrever destinos na VPS com `PHASE2_EVIDENCE` e `HTTP_EVIDENCE`.

## Limites e decisões

Nenhum payload foi recebido de conta real. Nomes e cabeçalhos seguem o plano entregue, sem certificação atual de contratos externos. Uma homologação posterior precisa confrontar documentação e payloads oficiais, sem usar esta prova como evidência dessa compatibilidade.

Estornos parciais usam a extensão fictícia `_fixture_partial_refund: {id: "FIXTURE-...", amount: 3}`. Cada ID distinto é preservado e retry não soma duas vezes. Não se afirma que a extensão exista em webhook real. Estorno sem identidade/valor comprovados recebe `review_reason`; não infere valor integral. Estorno acima do valor aprovado não altera saldo nem estado da compra. Moedas e valores conflitantes, colisões de notificação ou reatribuição de site geram inbox `failed` para revisão, sem aplicação parcial.

A inbox garante durabilidade, não SLA de 2 segundos ou retry automático de falhas permanentes; worker retoma apenas `pending`. Exposição de revisão nesta fase é SQL/evidência. Não há tela de revisão, fila CAPI, Meta, login de painel, agregação, IP-match, janela de sete dias ou receita consolidada. Origem por sessão é preservada; sem sessão válida fica declarada/desconhecida. SID ambíguo entre sites exige chave de site. Não coletamos nem persistimos dados de comprador ou corpo bruto, apenas campos normalizados permitidos.

## Execução VPS e reversão

Executor: Infra · Sharkpanel. Preservar unidade, base e portas da fase 1. Implantar fase 2 em diretório irmão e base própria, com unit transitória própria e restrição de rede a loopback. Preparar backup do escopo novo antes de iniciar; registrar containers, rotas, portas fora do teste e HTTP/TLS checkout antes/depois. Reexecutar 12 testes da fase 1 + 14 casos da fase 2 e teste HTTP nesta VPS. Registrar em `../vps/FASE2-PROVA.md`, copiar evidências e verificar persistência após reinício controlado. Reversão: parar só a unidade nova; portas da fase 2 liberadas e fase 1 continua ativa. Não tocar outros serviços, cron, credenciais, TLS, firewall ou produtos.
