# Rastreador — Fase A local

Laboratório independente: Node 26 e PostgreSQL WASM/PGlite (dependência já instalada da F1). Reutiliza migrações e coletor F1 e os exemplos/validação de autenticação F2. Não altera fases anteriores nem serviços na VPS.

## Iniciar e testar

```bash
TRACKER_A_DATA=/tmp/rastreador-fase-a-nova-base TRACKER_A_PORT=19361 node src/server.mjs
node --test tests/phase-a.test.mjs
node --test tests/http.test.mjs
```

Abrir http://127.0.0.1:19361 neste computador OpenBot. Contas exclusivamente fictícias: aurora e horizonte; senhas de demonstração fixture-aurora-only e fixture-horizonte-only, respectivamente. Não reutilizar esse login/senha em produção. Cookie de sessão aleatório, HttpOnly/SameSite, validade de uma hora, senha derivada com scrypt. Aplicação vinculada a loopback; nenhum link público. Para ver no chat remoto, consultar capturas anexas. Desligar apenas o processo Fase A reverte o laboratório; base pode ser preservada para inspeção.

## Campos e dinheiro

Nome é proveniente de buyer.name Hotmart / customer.name nos exemplos Cakto/Kirvano. UTMs mantêm as cinco chaves; sessão vinculada tem precedência, complemento vem do checkout. fbclid do exemplo é salvo separadamente. Valores monetários em centavos. Principal e bump separados; total já inclui ambos. Campos ausentes ficam nulos, nunca inferidos como zero. Ausência de bump confirmada no exemplo => false e bump 0.

Os envelopes derivados de `fase2/fixtures/sales.mjs` são exemplos fictícios, não uma homologação dos contratos das plataformas. `_fixture_items` é extensão sintética explícita para testar divisão de valores (não se alega que exista no webhook real). A Fase B precisa mapear itens, IDs principais/adicionais e callbacks reais de cada plataforma. O laboratório rejeita pedidos cujo ID não comece por FIXTURE-. Nunca enviar clientes, tokens ou pedidos reais a estas rotas.

Idempotência: inbox por entrega, pedido por integração/plataforma/transação, notificação por integração/plataforma/chave. Reenvio não soma venda nem reembolso. Reembolso total de um pedido conhecido desconta o saldo ainda não estornado; parciais usam a extensão sintética F2. Estorno anterior à aprovação fica em revisão para não inventar valor. Status estornado preserva o histórico da aprovação. Bruto menos estornos no período é líquido por fluxo, sem taxas; ROAS usa receita líquida da coorte e não soma moedas.

## Fonte de gastos preparada, desligada

`ad_spend_daily` contém site/dia/ID/nome de campanha/moeda/gasto em centavos e RLS. `spend.mjs` prepara exclusivamente GET diário no Insights (`level=campaign`, `time_increment=1`) e calcula CPA/ROAS. Nenhuma função faz fetch, lê token, consulta conta ou gasta. O importador sintético é testável com upsert; o painel continua aguardando conexão, com valores null e tabela vazia.

Preparação baseada na [documentação Insights da Meta](https://developers.facebook.com/docs/marketing-api/insights/v9.0), consultada em 07/12/2026. A documentação exibe versão mais recente; v26.0 do projeto precisa ser validada na fase B. Campos: date_start/date_stop, campaign_id/campaign_name, account_currency e spend. Permissão planejada ads_read, token futuro somente Authorization no servidor.

Requisitos da futura conexão: autorização do dono, associação conta→dono/site sem rateio duplicado, fuso da conta compatível com São Paulo, moeda, paginação, erros e data da última sincronização. Só associar venda quando utm_campaign for ID exato da campanha; nomes parecidos não provam atribuição. CPA = gasto/compras aprovadas no dia; ROAS = receita líquida (aprovado menos reembolsado da coorte)/gasto. Zero no denominador => indisponível. Sem fonte => aguardando conexão, nunca zero. A API real e a atribuição continuam não homologadas.

## Isolamento

Identidade é resolvida na sessão do servidor e aplicada a cada transação SQL com papel authenticated e auth.uid. RLS filtra sites, pedidos, eventos e gastos; o cliente não escolhe owner. A rota rejeita site de outra conta, não retorna nenhuma lista global e não possui endpoint de evidências privadas. Demonstração de autenticação local, não Supabase/Auth hospedado.

## Fases seguintes

B e C não iniciadas. B exige liberação dos acessos, segredos somente variáveis de ambiente na VPS isolada (não arquivos de token), contratos reais, teste único Meta e inventário de emissores. C exige autorização escrita de publicação e instalação em uma LP por vez. Nada do comando antigo com token em arquivo deve ser executado: a instrução atual substitui esse mecanismo para a futura fase B.
