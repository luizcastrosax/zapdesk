// Agendador: roda a cada minuto (pg_cron) e também logo após disparar uma campanha.
import * as C from './core.ts';
const { all, get, emit } = C;

async function processScheduled() {
  const due = await all("select * from scheduled_messages where status = 'pending' and send_at <= now() order by send_at limit 50");
  for (const s of due) {
    // Marca antes de enviar para evitar envio duplo em execuções simultâneas.
    const claimed = await get("update scheduled_messages set status = 'sending' where id = ? and status = 'pending' returning id", s.id);
    if (!claimed) continue;
    const conv = await C.getConversation(s.conversation_id);
    const author = s.created_by ? await get('select * from users where id = ?', s.created_by) : null;
    try {
      const m = await C.sendMessage(conv, author, { body: s.body, templateId: s.template_id, params: s.params ? JSON.parse(s.params) : [] });
      if (m.status === 'failed') throw new Error(m.error || 'falha no envio');
      await all("update scheduled_messages set status = 'sent' where id = ?", s.id);
    } catch (e) {
      await all("update scheduled_messages set status = 'failed', error = ? where id = ?", (e as Error).message, s.id);
      await C.systemMessage(s.conversation_id, `Mensagem agendada não enviada: ${(e as Error).message}`);
    }
    if (s.created_by) emit([`user:${s.created_by}`], 'scheduled:update', { id: s.id });
  }
}

async function processCampaigns() {
  await all("update campaigns set status = 'running', started_at = now() where status = 'scheduled' and scheduled_at <= now()");
  const running = await all("select * from campaigns where status = 'running'");
  for (const camp of running) {
    const channel = await get('select * from channels where id = ?', camp.channel_id);
    const tpl = await get('select * from templates where id = ?', camp.template_id);
    // Reserva o lote deste minuto (velocidade = mensagens por minuto).
    const recips = await all(`update campaign_recipients r set status = 'sending' from contacts c
      where r.id in (select id from campaign_recipients where campaign_id = ? and status = 'pending' order by id limit ? for update skip locked)
      and c.id = r.contact_id returning r.*, c.wa_id, c.name, c.blocked`, camp.id, camp.rate_per_min);
    for (const r of recips) {
      if (r.blocked) { await all("update campaign_recipients set status = 'skipped', error = 'contato bloqueado' where id = ?", r.id); continue; }
      const first = (r.name || '').split(' ')[0] || 'cliente';
      const params = (camp.params ? JSON.parse(camp.params) : []).map((p: string) => String(p).replaceAll('{nome}', first));
      try {
        const res: any = await C.wa.sendTemplate(channel, r.wa_id, tpl.name, tpl.language, params);
        await all('update campaign_recipients set status = ?, wa_message_id = ?, sent_at = now() where id = ?', res.simulated ? 'delivered' : 'sent', res.id || null, r.id);
        const contact = await get('select * from contacts where id = ?', r.contact_id);
        const conv = (await C.findActiveConversation(contact.id, channel.id)) || (await C.openConversation(contact, channel, 'pending'));
        const text = tpl.preview.replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => String(params[+n - 1] ?? ''));
        await all(`insert into messages (conversation_id, direction, type, body, wa_message_id, status) values (?, 'out', 'template', ?, ?, ?)`,
          conv.id, `[Campanha: ${camp.name}] ${text}`, res.id || null, res.simulated ? 'delivered' : 'sent');
        await all('update conversations set last_message_at = now(), last_message_preview = ? where id = ?', text.slice(0, 120), conv.id);
      } catch (e) {
        await all("update campaign_recipients set status = 'failed', error = ? where id = ?", (e as Error).message, r.id);
      }
    }
    const left = (await get("select count(*) n from campaign_recipients where campaign_id = ? and status in ('pending','sending')", camp.id)).n;
    if (!left) {
      await all("update campaigns set status = 'done', finished_at = now() where id = ?", camp.id);
      await C.audit(camp.created_by, 'campaign_done', 'campaign', camp.id);
    }
    emit(['managers'], 'campaign:progress', { id: camp.id });
  }
}

async function processFollowups() {
  const due = await all(`update followups f set notified = 1 from (select f2.id, c.name contact_name from followups f2 left join contacts c on c.id = f2.contact_id
      where f2.done = 0 and f2.notified = 0 and f2.due_at <= now()) x where f.id = x.id returning f.*, x.contact_name`);
  for (const f of due) emit([f.owner_id ? `user:${f.owner_id}` : 'managers'], 'followup:due', f);
}

async function processSla() {
  const min = Number(Deno.env.get('SLA_FIRST_RESPONSE_MIN') || 5);
  const late = await all(`update conversations set sla_warned = 1 where status in ('queued','open') and first_response_at is null
      and sla_warned = 0 and created_at <= now() - make_interval(mins => ?::int) returning id`, min);
  for (const l of late) emit(['managers'], 'sla:breach', { conversationId: l.id, minutes: min });
}

// Quem fechou o painel há mais de 3 minutos passa a offline.
async function processPresence() {
  const gone = await all("update users set status = 'offline' where status <> 'offline' and (last_seen_at is null or last_seen_at < now() - interval '3 minutes') returning id");
  for (const u of gone) emit(['all'], 'presence', { userId: u.id, status: 'offline' });
}

export async function tick() {
  const out: Record<string, string> = {};
  for (const [name, fn] of Object.entries({ processScheduled, processCampaigns, processFollowups, processSla, processPresence })) {
    try { await fn(); out[name] = 'ok'; } catch (e) { console.error('[tick]', name, e); out[name] = (e as Error).message; }
  }
  await C.flushEmits();
  return out;
}
