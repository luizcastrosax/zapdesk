# ZapDesk

Atendimento multiatendente e multinúmero no WhatsApp (API oficial da Meta), com CRM, funil de vendas, campanhas, agenda, chat interno e painel gerencial.

- **Painel**: arquivos na raiz (`index.html`, `styles.css`, `js/`), publicados pelo GitHub Pages.
- **Backend**: `supabase/functions/zapdesk-api/` (Supabase Edge Function, banco no schema `zapdesk`, agendador via pg_cron a cada minuto).
- **Webhook da Meta**: `https://ekhfnkwmphktbjqxlfub.supabase.co/functions/v1/zapdesk-api/webhook/whatsapp`
- `local/`: versão Node + SQLite para rodar num servidor próprio.
