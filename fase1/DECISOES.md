# Decisões — fase 1

- Implementar somente a fundação necessária à coleta; tabelas orders/capi_queue/daily_stats, webhooks e painel entram depois da revisão do dono. Sem credenciais reais ou chamadas à Meta.
- Usar SQL PostgreSQL real em PGlite persistente; compartilhar handler TypeScript entre harness Node e entrada Deno. Isso prova lógica e permissões locais, não o serviço Supabase real.
- Chaves compostas incluem site_id; dono lê somente seus sites via RLS (controle por linha). Escrita pública direta proibida; backend chama RPCs com papel de serviço.
- Consentimento negado por padrão no script; sem identidade persistente, URL ou props no lote anônimo. Banco só recebe contagem por site/dia/nome. UUIDs de transporte não são armazenados nesse modo.
- Não coletar texto de inputs nem propriedades arbitrárias; permitir metadados explicitamente listados e UTMs. Aplicação continua responsável por não colocar dados pessoais em nomes de rotas, UTMs ou textos de CTA.
- Não carregar nem modificar Pixel; não fabricar fbp/fbc nesta fase. Atribuição e deduplicação com a Meta permanecem sem teste.
- Configuração pública retorna somente domínios de checkout e seletores de CTA. Nenhum token de plataforma é modelado no frontend.
- Preservar parâmetro sck/src já existente com sufixo |sid_<uuid>; validar parser/plataformas somente na fase 2. Sem compra real nesta entrega.
- Limite usa minuto fixo do PostgreSQL. Teste de 21 requisições roda em uma transação para evitar falsa falha na virada do minuto. Produção permanece com limite por minuto fixo.
- Correção na retomada: scroll anônimo não exige percent, já que o script omite props sem consentimento. Teste de regressão e POST real no navegador retornaram 200.
- IP só é confiável após prova do gateway. Não guardar IP bruto; usar hash salgado para controle de taxa. Sem gateway validado, compartilhar limite é uma escolha conservadora documentada.
