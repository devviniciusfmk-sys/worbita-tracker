# Worbita · cadastro real (candidato local)

Esta versão prepara uma área autenticada para inserir os dados corretos de sites, BMs, Pixels, contas de anúncios, checkouts e produtos. Ela não semeia fixtures, não mostra números fictícios e não conecta serviços externos. O banco é persistente quando iniciado com `TRACKER_B_DATA`; use sempre uma pasta vazia separada da base da demonstração.

Consulte [CONFIGURACAO-REAL.md](CONFIGURACAO-REAL.md) para o modelo do cadastro, isolamento, arquivos protegidos e limites. O relatório anterior da Fase B registra a validação do laboratório antigo e não certifica esta versão como produção.

A versão ainda não foi publicada em `tracker.example.com`. Antes disso, precisa de revisão de segurança e QA no servidor, diretório persistente com backup/rollback e credenciais de acesso de serviço configuradas com permissão `0600`. Os cadastros não ativam venda, Ads Insights, webhook, Meta CAPI ou script de LP.

Skills usadas: dashboards-profissionais e ui-ux-pro-max.
