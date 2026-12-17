# Worbita Tracker

> **Português abaixo · English below**

Rastreador de funil próprio para ofertas digitais de ticket baixo: script de página, coletor de eventos, receptor de webhooks de checkout (Cakto e Hotmart), atribuição venda ↔ visita e envio de compras para a Meta Conversions API. Rodou em produção numa VPS própria em dezembro de 2026, medindo duas landing pages de anúncios.

## Português

### O problema

Em ofertas de ticket baixo vendidas por checkouts de terceiros (Cakto, Hotmart, Kirvano), o pixel do navegador perde a origem da venda: o clique do anúncio (`fbclid`/`fbc`) fica na landing page e o pagamento acontece em outro domínio. Sem isso, a campanha otimiza "Purchase" às cegas e não dá para saber qual anúncio vendeu.

O Worbita resolve isso com dados próprios: registra a visita, passa um identificador de sessão para o link do checkout, recebe a venda por webhook, liga a venda à visita e devolve a compra para a Meta pelo servidor, sem contar duas vezes.

### Arquitetura

```mermaid
flowchart LR
  LP["Landing page"] -->|"t.js ~6 KB"| C["Coletor /collect"]
  LP -->|"link do checkout + sck=sid_UUID"| CK["Checkout Cakto / Hotmart"]
  C --> DB[("PostgreSQL / PGlite")]
  CK -->|"webhook assinado"| W["Receptor /webhooks/cakto"]
  W -->|"1. sck = sessão; 2. fbclid = sessão"| DB
  W --> O[("capi_outbox")]
  O -->|"worker com retry; event_id = id do pagamento"| M["Meta Conversions API"]
  DB --> P["Painel: visitas, rolagem, cliques, vendas, campanhas"]
```

1. **Script de página (`t.js`)**: carrega assíncrono, guarda visitante e sessão só com consentimento (LGPD), registra page view, rolagem 25/50/75/90, cliques em CTA, rotas SPA e presença. Decora links de checkout com UTMs e o id de sessão (`sck` na Cakto e Hotmart, `src` na Kirvano), preservando o valor que já existia.
2. **Coletor (`worbita-coletor-20261215/`)**: servidor Node sem framework atrás do Traefik, escutando só em 127.0.0.1. Valida origem exata por site (CORS), limita taxa com hash salgado do IP (IP bruto não é guardado), enriquece com GeoIP e perfil de dispositivo.
3. **Receptor de vendas (`vendas.mjs`)**: aceita o webhook da Cakto por segredo ou HMAC com `timingSafeEqual`; é idempotente por pedido; trata aprovação, reembolso, chargeback, Pix gerado e abandono. Liga a venda à visita primeiro pelo `sck` e, se faltar, pelo `fbclid` da sessão.
4. **Conversions API (`capi.mjs`)**: fila em tabela (`capi_outbox`) com retry e backoff; `event_id` = id do pagamento, o mesmo que o pixel do checkout usa, para a Meta deduplicar. E-mail e telefone saem só em SHA-256. Desligado por padrão (`CAPI_ENABLED=1` para ligar).
5. **Banco**: SQL PostgreSQL real com RLS e funções restritas a `service_role`, rodando em PGlite (Postgres em WASM) persistente; as mesmas migrations servem para Supabase.
6. **Painel e cadastro (`fase-b/`, `fase-b-integracao/`)**: área autenticada para cadastrar sites, Business Managers, pixels, contas de anúncio, checkouts e produtos, com isolamento por dono; leitura de gasto da Meta (Insights); receptor de homologação para Hotmart e Cakto.

### Stack

| Camada | Tecnologias |
|---|---|
| Script de página | JavaScript puro (ES5, sem dependências), minificado com Terser |
| Back-end | Node.js (ES modules, `node:http`), TypeScript no handler compartilhado com Deno/Supabase Edge |
| Banco | PostgreSQL (PGlite/WASM, migrations compatíveis com Supabase), RLS |
| Integrações | Webhooks Cakto e Hotmart, Meta Conversions API e Marketing API (Insights), GeoIP (MaxMind) |
| Infra | VPS Linux, systemd (LoadCredential para segredos), Traefik |
| Testes | `node:test` (SQL, HTTP, permissões, reenvio, concorrência, persistência) |

### Estrutura

| Pasta | O quê |
|---|---|
| `fase1/` | Fundação: script, coletor, migrations, harness local com duas landing pages e testes |
| `fase-a/` | Painel de laboratório multi-conta, normalização de vendas e gasto |
| `fase2/` | Vendas: migrations, normalização de webhooks Hotmart/Cakto/Kirvano, RLS |
| `fase3/` | Meta CAPI: fila de teste, webhooks com escopo por conta, painel visual, testes de segurança |
| `worbita-coletor-20261215/` | Versão de produção do coletor + vendas + CAPI + painel |
| `fase-b/` | Painel e cadastro autenticado (candidato local) |
| `fase-b-integracao/` | Painel ligado a dados reais, Insights da Meta, receptor de homologação, release candidato |

### Rodar localmente (fase 1)

```bash
cd fase1
npm install
node --test tests/phase1.test.mjs   # 11 testes de SQL/HTTP/permissões
node local/server.mjs               # coletor :18761, LP A :18762, LP B :18763
```

Copie `.env.example` para `.env` e preencha só o que for usar. Segredos (webhook da Cakto, token da Meta) são lidos de arquivos, nunca de variáveis com o valor.

### Decisões de projeto

- Consentimento negado por padrão: sem consentimento só entra uma contagem anônima por site/dia.
- Nada de texto de formulário nem propriedades arbitrárias; só metadados listados e UTMs.
- Compra enviada pelo servidor com o mesmo `event_id` do pixel do checkout, para não duplicar.
- Envio para a Meta desligado por padrão; testes nunca disparam eventos reais.

### Meu papel

Dono do produto e arquiteto. Defini o problema, o modelo de atribuição e as regras de privacidade, e dirigi agentes de IA de código (Codex/GPT, Claude Code) que implementaram por fases, com testes e auditoria por um segundo modelo antes de cada publicação. Operei a publicação na VPS e a ligação com os checkouts e a Meta.

### Estado

Coletor, script e receptor de vendas da Cakto rodaram em produção em dezembro de 2026. Painel multiusuário estilo SaaS em redesenho.

Testes (`node --test`, PGlite 0.6.0, Node 22): fase1 11/12, fase-a 14/17, fase2 15/15, fase3 25/25, fase-b-integracao 16/16. A `fase-b` é um candidato antigo cujos testes falham (`Error: identity`) também na pasta original; foi substituída pela `fase-b-integracao`.

---

## English

**Worbita Tracker** is a first-party funnel tracker for low-ticket digital offers sold through third-party checkouts (Cakto, Hotmart). Browser pixels lose the ad click (`fbclid`/`fbc`) when the buyer moves from the landing page to the checkout domain, so campaigns optimize for purchases they never see.

How it works:

- A ~6 KB consent-aware page script records sessions, scroll depth, CTA clicks and SPA routes, and decorates checkout links with UTMs and a session id (`sck`).
- A dependency-free Node.js collector behind Traefik validates exact origins, rate-limits with salted IP hashes (no raw IPs stored) and writes to PostgreSQL (PGlite) with row-level security.
- A signed, idempotent checkout webhook receiver joins each sale to its visit by session id, then by `fbclid`.
- A table-backed outbox sends purchases to the Meta Conversions API with retries and `event_id` = payment id, matching the checkout pixel for deduplication; emails and phones are SHA-256 hashed.
- An authenticated dashboard registers sites, Business Managers, pixels, ad accounts and products, and reads Meta Insights spend.

Stack: vanilla JS (Terser), Node.js ES modules, TypeScript (shared with Deno/Supabase Edge), PostgreSQL/PGlite with RLS, Meta Conversions API and Marketing API, systemd, Traefik, `node:test`.

My role: product owner and architect. I defined the attribution model and privacy rules and directed AI coding agents (Codex/GPT, Claude Code) phase by phase, with tests and a second-model audit before each release, then ran the VPS deployment and the checkout/Meta wiring. It ran in production in December 2026 on two ad landing pages.

---

Licença / License: MIT. Domains, IDs and keys in this repository are placeholders (`example.com`, `SEU_PIXEL_ID`).
