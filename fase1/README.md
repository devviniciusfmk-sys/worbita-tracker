# Rastreador Low-Ticket — fase 1 local

Implementado e verificado somente em ambiente local isolado. Dados fictícios. Nenhuma conta conectada, credencial real usada, publicação, compra, Pixel ou Jornal alterado. Fases 2 e 3 não iniciadas.

## Arquivos

- `supabase/migrations/202612060001_foundation.sql`: sites, visitors, sessions, events, presence, anonymous_daily; índices, chaves por site, RLS e RPCs restritas a service_role.
- `supabase/migrations/202612060002_origin.sql`: preflight com validação de origem exata.
- `supabase/functions/collect/handler.ts`: mesmo coletor usado no teste local e na entrada Edge; validação, CORS, consentimento e sanitização.
- `supabase/functions/collect/index.ts`, `supabase/config.toml`: entrada Deno preparada, sem implantação.
- `public/t.source.js`, `public/t.js`: fonte e artefato de 5.778 bytes, sem dependências de navegador.
- `local/db.mjs`, `local/server.mjs`, `local/lp.html`: PostgreSQL WASM/PGlite persistente e duas LPs em origens diferentes.
- `tests/phase1.test.mjs`: testes SQL/HTTP, permissões, reenvio, concorrência e persistência.
- `evidence/tests.tap`, `sql-persistence.json`, `browser-persistence.json`, `browser-consent.json`: provas; caminhos relativos a `evidence/`.
- `DECISOES.md`: escolhas e limites desta fase.

## Reproduzir neste ambiente

Node 26 e PGlite 0.6.0 foram usados. O harness tenta primeiro a dependência do pacote; neste computador existe fallback explícito em `Shared/myaccessplay-coral-review/node_modules/@electric-sql/pglite`. Não altera esse projeto. Em outra máquina instale as versões do `package.json` com `npm install`. A instalação limpa não foi verificada: este shell não tem npm. Também é possível fornecer `PGLITE_MODULE` com caminho absoluto para o módulo PGlite.

```bash
cd ~/worbita-tracker/fase1
node --test tests/phase1.test.mjs
node local/server.mjs
```

O último comando roda em primeiro plano; Ctrl+C encerra. O servidor liga somente em 127.0.0.1: coletor 18761, LP A 18762, LP B 18763. A execução de entrega foi encerrada após salvar as provas. O banco fictício continua em `.local-data/`. Para outra base, use `TRACKER_DATA` apontando a um diretório novo; não apague uma base existente.

1. Abra `http://127.0.0.1:18762/?utm_source=fixture_alpha&utm_campaign=local_fase1` e depois `http://127.0.0.1:18763/?utm_source=fixture_beta&utm_campaign=local_fase1` no navegador deste servidor.
2. Em cada LP clique CTA, role até o fim, volte e use Trocar rota SPA. Clique os três checkouts e Enviar lote. Os links fictícios impedem navegação: nenhuma compra é feita. Hotmart conserva `sck=existing` e acrescenta `|sid_<uuid>`; Cakto usa sck e Kirvano usa src. UTMs seguem o link.
3. Abra `http://127.0.0.1:18761/__evidence`. Deve mostrar sessões e eventos nos dois site_id, `isolation.mismatches=0`, `privacy.forbidden_input_captures=0`, scroll e presença. A consulta também salva `evidence/browser-persistence.json`.
4. Abra LP B com `?consent=denied`. Clique CTA, role, Enviar lote. No painel de rede os POSTs devem receber 200 e conter somente site_key, consent:false e eventos sem URL/props/vid/sid. No armazenamento não deve haver chaves `lt:` desse site; Hotmart fica com `sck=existing`. Somente anonymous_daily aumenta; nenhuma sessão identificada nova deve surgir.
5. Clique Aceitar medição: vid/sid passam a existir e os checkouts recebem o sid. Clique Recusar medição: chaves e decoração somem; a próxima page_view é anônima. Nenhum recurso da Meta é carregado em qualquer estado desta fase.
6. Os testes automatizados usam bases temporárias próprias e reabrem uma delas após fechar para provar persistência. O TAP deve terminar com 12 testes, 12 pass, 0 fail (inclui o teste pai).

## Supabase real — comandos somente para revisão futura

Não executados. Antes de qualquer implantação, revisar migrações/grants no projeto alvo e validar gateway, autenticação e ambiente Deno. Nesta fase não conectar projeto.

```bash
supabase db push
supabase functions deploy collect
```

Variáveis exclusivamente do backend: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e `RATE_LIMIT_SALT` (aleatório, mínimo 16 caracteres). `TRUST_GATEWAY_IP` deve permanecer desativado até provar que o gateway sobrescreve x-forwarded-for; sem essa prova o limite agrupa os clientes na mesma origem de IP de segurança. Não colocar esses valores em HTML/JS. O site_key é público. `verify_jwt=false` permite a coleta pública; RPCs e tabelas continuam protegidas. Origin e site_key são controles de roteamento/abuso e podem ser forjados fora do navegador.

Snippet futuro, sem implantação:

```html
<script async src="https://SEU-CDN/t.js" data-site="CHAVE_PUBLICA_DO_SITE" data-endpoint="https://SEU-PROJETO.supabase.co/functions/v1/collect" data-consent="denied"></script>
```

O banner existente precisa chamar `tr('consent', {granted:true, version:'sua-versao'})` após aceite e `tr('consent', false)` após recusa. A fixture concede consentimento por padrão somente para facilitar os casos positivos; não é um banner de produção.

## Limites observados

As duas LPs são HTML local com troca de rota via History API, não projetos reais do Lovable. Não foi verificada instalação no editor, CSP/cache do domínio publicado, integração com banner real, roteamento React completo ou scripts de terceiros. Não há validação do runtime/gateway/Auth real do Supabase: PostgreSQL WASM usa papéis e auth.uid() locais simulados, executando o SQL real. Instalação limpa de dependências e build via npm não foram executados neste shell.

Ainda fora desta fase: webhooks, compras de teste nas três plataformas, CAPI/Purchase, fbq, fbp/fbc, geolocalização, agregação de vendas, painel/login e publicação. Não interpretar initiate_checkout como venda. Contadores sem consentimento não deduplicam retries; beacon confirma enfileiramento pelo navegador, não entrega garantida. Fila do script é somente em memória, até 100 eventos; o coletor admite 300 eventos por sessão e 20 requisições por minuto fixo/IP. O teto pode perder eventos em sessões longas. Realtime e retenção automática ainda não configurados.

Skills: conversion-tracking (incluindo references/browser-side.md).
