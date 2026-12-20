# ZapDesk

Atendimento multiatendente e multinúmero no WhatsApp (API oficial da Meta), com CRM, funil de vendas, campanhas, agenda, chat interno e painel gerencial.

## Rodar em 3 minutos

```bash
npm install
cp .env.example .env      # ajuste JWT_SECRET
npm start                 # http://localhost:3000
```

Acessos iniciais (troque as senhas em Administração › Usuários):

| Papel | E-mail | Senha |
|---|---|---|
| Administrador | admin@zapdesk.local | admin123 |
| Atendente | ana@zapdesk.local | ana123 |

Sem número conectado, use **Administração › Simulador** para criar mensagens de clientes e treinar a equipe.

## Funcionalidades

| Item da especificação | Onde está |
|---|---|
| Atendimento com filas | Inbox › aba Fila; distribuição automática por equipe, carga e limite por atendente |
| Chat interno | Chat da equipe (sala geral + diretas; `#123` cita um atendimento) |
| Caixa de entrada unificada | Inbox reúne todos os números e equipes |
| Mensagens multimídia | Anexo ou arrastar arquivo (imagem, vídeo, áudio, PDF); recebimento com visualização |
| Transferência | Botão Transferir: para equipe e/ou atendente, com recado |
| Controle de tickets | Status (fila, em atendimento, aguardando cliente, encerrado), prioridade, nº do ticket, histórico |
| Gestão de contatos | Contatos: cadastro, bloqueio, observações, histórico, importação/exportação CSV |
| Filtros e etiquetas | Filtros por número, equipe, atendente, etiqueta, status, prioridade, período, não lidas e busca no texto |
| CRM e oportunidades | Funil de vendas: oportunidades com valor, responsável, previsão e cliente |
| Funil de vendas | Kanban com arrastar e soltar, vários funis, probabilidade por etapa, motivo de perda |
| Acompanhamento de negociações | Linha do tempo com notas, ligações, reuniões, mudanças de etapa e valor |
| Follow-ups | Agenda: tarefas com data e alerta no painel/navegador no horário |
| Campanhas de disparo | Campanhas: template aprovado, variáveis com `{nome}`, velocidade controlada |
| Seleção por etiquetas ou arquivo | Público por etiquetas e/ou planilha CSV |
| Histórico de campanhas | Lista e detalhe com enviadas, entregues, lidas, respostas e falhas por contato |
| Usuários, equipes e permissões | Administração: papéis (admin, supervisor, atendente) + 9 permissões finas |
| Painel administrativo | Administração: números, equipes, horários, mensagens automáticas, templates, funis, auditoria |
| Agendamento de mensagens | Botão Agendar no chat (texto ou template); lista em Agenda |
| Dashboards e relatórios | Painel gerencial: operação ao vivo, tempos, desempenho por atendente, vendas, campanhas; exportação CSV |

## Conectar números reais (vários números)

Cada número é um registro em **Administração › Números de WhatsApp**.

1. No [Meta for Developers](https://developers.facebook.com/), crie um app Business e adicione o produto WhatsApp.
2. Adicione e verifique o número na conta WhatsApp Business. Copie o **Phone number ID**.
3. Crie um usuário do sistema no Gerenciador de Negócios e gere um **token permanente** com `whatsapp_business_messaging` e `whatsapp_business_management`.
4. Cadastre o número no ZapDesk com o ID e o token.
5. Em Webhooks do app: URL `https://SEU_DOMINIO/webhook/whatsapp`, token de verificação igual a `WA_VERIFY_TOKEN`, assine `messages`. Preencha `WA_APP_SECRET` para validar a assinatura.
6. Cadastre em **Templates** os modelos aprovados na Meta (mesmo nome e idioma).

Regras da Meta que o sistema já respeita: resposta livre só até 24h após a última mensagem do cliente; fora disso, e em campanhas, só template aprovado.

## Arquitetura

```
src/
  server.js              HTTP, rotas, tempo real, agendador
  config.js              variáveis de ambiente
  db.js                  schema SQLite (WAL) e dados iniciais
  auth.js                JWT, papéis e permissões
  realtime.js            Socket.IO por usuário, equipe e gestores
  whatsapp/cloudApi.js   cliente da Cloud API (modo simulado sem token)
  services/
    conversations.js     filas, distribuição, envio, transferência, janela de 24h
    scheduler.js         agendadas, campanhas com limite de taxa, follow-ups, SLA
  routes/                inbox, contacts, crm, campaigns, team, reports, admin, webhook
public/                  painel web (JS puro, sem build)
```

Toda ação sensível vai para a tabela `audit_log` (Administração › Auditoria).

## Produção

- Rode atrás de HTTPS (Nginx, Caddy ou um PaaS). A Meta exige HTTPS no webhook.
- `docker build -t zapdesk . && docker run -p 3000:3000 -v zapdesk_data:/app/data --env-file .env zapdesk`
- Faça backup da pasta `data/` (banco e anexos).
- SQLite atende bem uma operação de dezenas de atendentes. Para centenas, migre para Postgres e Redis (o schema já está normalizado para isso).
