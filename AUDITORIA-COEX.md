# Atualização · dois canais supervisionados
As instruções antigas de implantação abaixo foram substituídas. Não configurar o receptor direto em paralelo.
Rotas da função zapdesk-coex: /horizontal/whatsapp (Mayara, final 4745) e /igreen/whatsapp (Luiz Castro, final 2238). Para cada rota, acrescentar HZ_ ou IG_ antes de TODAS as variáveis ZD_ respectivamente. Usar credenciais, verificadores, chaves de cofre e listas de administradores independentes. Atribuir o telefone completo apenas no ambiente privado do servidor. Usar o fluxo incorporado, sem ZD_PHONE_ID ou ZD_META_TOKEN. Não ativar disparos automáticos. O modo supervisionado grava entradas na área de consulta e não aciona o chat legado nem envia mensagens. Validar em homologação antes de migrar qualquer webhook. Banco compartilhado com segregação lógica por canal. A função publicada zapdesk-api usa c_base.ts e não requer r8.ts. A IA publicada é zapdesk-ia. Não substituir a versão ativa pelo código divergente do main.

# ZapDesk Horizontal | Auditoria e implantação isolada · 27/12/2026

Base main c03736ce6add6aaf5b2a01e3ed3b864c4ba5f801. Revisão estática e evidências do painel nesta sessão. Sem acesso ao banco de produção, ao console Meta ou à versão efetivamente implantada. Não publicar automaticamente.

## Achados e critérios para liberar

|Área|Evidência|Ação e aceite|
|---|---|---|
|P0 · versão|index.ts e core.ts importam r8.ts, c_db.ts, c_util.ts e c_rt.ts que retornaram 404 no conector|Recuperar o artefato implantado e reproduzir build antes de substituir zapdesk-api. Não sobrescrever a IA existente.|
|P0 · roteamento|js/admin.js usava location.origin no Pages|Corrigido nesta branch para o endpoint direto. Para coexistência usar o endpoint da ponte abaixo. Testar callback e envio real controlado.|
|P0 · histórico|r7.ts trata messages e statuses, sem reconhecimento das três famílias de coexistência|Ponte nova separa eventos. Confirmar mensagens de cada direção, contatos, recusa e completude dos lotes em homologação.|
|P0 · continuidade|r7.ts confirma antes de terminar o processamento. Erros podem ficar apenas em log|A ponte persiste eventos especiais antes de confirmar. Para mensagens normais continua existindo o risco no backend legado. Exigir fila durável, reprocessamento, reconciliação e restauração testada antes da escala.|
|P0 · empresas|c_conv.ts procura contatos por wa_id global. Chat geral em r4.ts|Tratar esta implantação como exclusiva de uma empresa. Antes de misturar marcas, exigir isolamento em contatos, equipes, mídia, exportações, agenda, campanhas e relatórios.|
|P1 · indicadores|40 registros de treino, 25 na fila, 0 no canal Horizontal. c_conv.ts e scheduler.ts podem marcar simulações como entregues|Excluir treino do painel padrão e do SLA. Não interpretar 0 vendas como taxa de conversão real.|
|P1 · IA|Treino de Mayara e Rafaela visível, lógica r8 não recuperada|Copiloto separado, recuperação lexical, aprovação manual e fontes. Sem conexão automática a r8, sem treinamento de pesos. Validar preços, recusas e transferência com casos revisados.|
|P1 · CRM e agenda|Funil vazio. r2.ts cria follow-ups e scheduler.ts reserva envios|Testar reatribuição, atraso, cancelamento e retomada de itens em sending após interrupção.|
|P1 · campanhas|Filtro de bloqueados existe. Evidência de autorização por finalidade não confirmada|Validar opt-in, descadastro e aprovação do template na Meta antes de disparar.|
|P1 · administração|Atalho /pix incompleto, auditoria de ações visível|Desabilitar atalho até revisão, conferir perfis de teste e acesso por função. Nenhuma alteração de conta feita.|

