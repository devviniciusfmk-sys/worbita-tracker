# Candidato isolado do Rastreador

Este pacote contém um receptor de webhooks autenticados e uma fila local para eventos de compra. Requer Node.js 22.13 ou mais recente. A configuração entregue tem zero rotas e o envio Meta está desativado no código e no SQLite. O servidor só escuta em `127.0.0.1`. O pacote não instala serviço nem configura proxy.

## Validação sem HTTP POST

```sh
node --test candidate.test.mjs
```

A suíte chama o receptor em processo com bytes assinados e dados sintéticos. A porta padrão para a verificação HTTP por GET é 19596. Para iniciar em loopback com zero rotas, crie um diretório privado vazio e execute:

```sh
META_SEND=false TRACKER_CANDIDATE_STATE=/caminho/privado/estado \
TRACKER_CANDIDATE_CONFIG="$PWD/config.disabled.json" node server.mjs
```

## Configuração por oferta

`integrations[]` recebe `platform` (`cakto` ou `hotmart`), `account`, `integration`, `credential` (nome de arquivo de credencial no `CREDENTIALS_DIRECTORY`) e `offers[]`. Cada oferta tem `id`, `product`, `pixel`, `sourceUrl` e `mode`. O modo `combined` exige a estrutura de cobrança agrupada da Cakto. O modo `single` descreve uma cobrança independente. O modo `review` retém o pedido para conciliação. Uma rota tem a forma `/webhooks/<plataforma>/<integracao>`.

Mapa exclusivamente sintético da suíte:

| Oferta | Pixel | Tratamento |
| --- | --- | --- |
| combo | 950001 | R$ 29,90 no item principal e R$ 10,00 no bump dentro de um evento de R$ 39,90 |
| bump | 950001 | Retido quando chega sem prova da cobrança agrupada |
| extra | 950002 | Cobrança separada de R$ 9,90 |
| upsell | 950003 | Cobrança separada de R$ 19,90 |
| hot-combo | 950001 | Retido para conciliação |

O SQLite armazena a projeção normalizada do recibo, os valores por item e o identificador de cada cobrança. O recibo omite o e-mail e outros dados de correspondência do payload original. A fila exige registro externo de consentimento vinculado à conta, integração, plataforma, pedido, oferta, Pixel e hash do comprador. Não existe rota de gravação para consentimento. Cada cobrança tem um único identificador de evento persistido. O destino e o valor não são recalculados nas retentativas aceitas como duplicatas.

Antes de ativar uma oferta real, é preciso obter o mapa confirmado, a fonte autorizada de consentimento e o contrato de cada provedor, revisar a regra de retenção e decidir se a projeção atende à exigência de recibo original. O QA também precisa comprovar a paridade do identificador com o emissor anterior e os IDs do navegador quando aplicável. Pulsefy não tem adaptador neste pacote.
