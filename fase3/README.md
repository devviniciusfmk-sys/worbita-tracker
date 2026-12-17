# Fase 3 local — reprodução

Objetivo: permitir ao gestor conferir vendas fictícias por site, restituições e unicidade de Purchase. Não é implantação nem autenticação de produção.

Requer Node com suporte a TypeScript (executado em Node 26) e dependências já instaladas de fase1/package.json, inclusive PGlite. Instalação limpa não validada nesta fase.

Na pasta `Shared/rastreador-low-ticket/fase3`:

```bash
node --test tests/phase3.test.mjs
```

Crie uma pasta nova vazia para a base fictícia e inicie, em terminal próprio:

```bash
TRACKER_DATA=/tmp/rastreador-f3-repro-novo TRACKER_PORT=18961 node src/server.mjs
```

Em outro terminal, com portas 18961–18963 livres:

```bash
node tests/http.mjs
```

Abra http://127.0.0.1:18961/ . Acesso público de demonstração: fixture / fixture-only. Esse par é fictício, impresso na tela. Filtre 06/12/2026: três pedidos, bruto BRL 89,70, restituições BRL 21,00, líquido por fluxo BRL 68,70. Dois pedidos no site A e um no B; desconhecido vazio. Dois sites de teste estão em 18962 e 18963. API do painel exige cookie de sessão HttpOnly/SameSite Strict; origem externa e senha incorreta recusadas; logout revoga a sessão.

Pare o servidor com Ctrl+C, inicie novamente com o mesmo TRACKER_DATA e execute:

```bash
RESTART_CHECK=1 node tests/http.mjs
```

O teste de modelo BI 8 reenvia ao simulador duas vezes após a primeira entrega, inclusive após reabrir a base: número de recibos e identificadores permanecem iguais; tentativas e deliveries chegam a 3. O teste HTTP repete notificações dos três provedores e confere persistência após reinício.

Rollback local: parar apenas o processo deste laboratório. Não há serviços instalados. Bases temporárias são preservadas; não apagar bases alheias. Não executar em VPS ou expor as portas: login fixo e memória de sessão são apenas demonstração.

Dados: fixtures sintéticas de 06/12/2026; SQL/PGlite local. Consulte ACEITE-BI.md, PROVA.md e ROTEIRO-META.md.
