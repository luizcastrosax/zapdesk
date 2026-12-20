import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ Campanhas ============
const STATS = `(select count(*) from campaign_recipients x where x.campaign_id = k.id) total,
  (select count(*) from campaign_recipients x where x.campaign_id = k.id and x.status = 'pending') pending,
  (select count(*) from campaign_recipients x where x.campaign_id = k.id and x.status in ('sent','delivered','read')) sent,
  (select count(*) from campaign_recipients x where x.campaign_id = k.id and x.status in ('delivered','read')) delivered,
  (select count(*) from campaign_recipients x where x.campaign_id = k.id and x.status = 'read') read,
  (select count(*) from campaign_recipients x where x.campaign_id = k.id and x.status in ('failed','skipped')) failed,
  (select count(distinct x.contact_id) from campaign_recipients x join conversations v on v.contact_id = x.contact_id
     join messages m on m.conversation_id = v.id and m.direction = 'in' and m.created_at >= x.sent_at
     where x.campaign_id = k.id and x.sent_at is not null) replied`;
app.get('/api/campaigns', async (c) => {
  await auth(c, 'campanhas.gerenciar');
  return c.json(await all(`select k.*, ch.name channel_name, t.name template_name, u.name author_name, ${STATS}
    from campaigns k join channels ch on ch.id = k.channel_id left join templates t on t.id = k.template_id left join users u on u.id = k.created_by order by k.id desc`));
});
app.post('/api/campaigns/audience', async (c) => {
  await auth(c, 'campanhas.gerenciar');
  const tags = ((await body(c)).tagIds || []).map(Number).filter(Boolean);
  if (!tags.length) return c.json({ count: 0 });
  return c.json({ count: (await get(`select count(distinct c.id) n from contacts c join contact_tags x on x.contact_id = c.id where c.blocked = 0 and x.tag_id = any(?::bigint[])`, tags)).n });
});
app.get('/api/campaigns/:id', async (c) => {
  await auth(c, 'campanhas.gerenciar');
  const k = await get(`select k.*, ch.name channel_name, t.name template_name, t.preview, ${STATS}
    from campaigns k join channels ch on ch.id = k.channel_id left join templates t on t.id = k.template_id where k.id = ?`, +c.req.param('id'));
  if (!k) throw fail(404, 'campanha não encontrada');
  k.recipients = await all('select r.*, c.name, c.wa_id from campaign_recipients r join contacts c on c.id = r.contact_id where r.campaign_id = ? order by r.id limit 2000', k.id);
  return c.json(k);
});
app.post('/api/campaigns', async (c) => {
  const u = await auth(c, 'campanhas.gerenciar');
  const b = await c.req.parseBody() as Record<string, any>;
  const tagIds = String(b.tagIds || '').split(',').map(Number).filter(Boolean);
  const channel = await get('select * from channels where id = ?', +b.channelId);
  const tpl = await get('select * from templates where id = ?', +b.templateId);
  if (!b.name || !channel || !tpl) throw fail(400, 'nome, canal e template são obrigatórios');
  const params = b.params ? JSON.parse(b.params) : [];
  if (params.length < tpl.params_count) throw fail(400, `o template exige ${tpl.params_count} variável(is)`);
  const ids = new Set<number>();
  if (tagIds.length) (await all('select distinct c.id from contacts c join contact_tags x on x.contact_id = c.id where c.blocked = 0 and x.tag_id = any(?::bigint[])', tagIds)).forEach(r => ids.add(r.id));
  let imported = 0, invalid = 0;
  if (b.file instanceof File) {
    for (const row of C.parseCsv(await b.file.text())) {
      const waId = C.normalizePhone(row.telefone || row.whatsapp || row.phone || row.celular);
      if (!waId) { invalid++; continue; }
      let ct = await get('select id from contacts where wa_id = ?', waId);
      if (!ct) ct = await get('insert into contacts (wa_id, name) values (?, ?) returning id', waId, row.nome || row.name || null);
      ids.add(ct.id); imported++;
    }
  }
  if (!ids.size) throw fail(400, 'público vazio: escolha etiquetas ou envie um CSV');
  const scheduled = b.scheduledAt ? new Date(b.scheduledAt) : null;
  const status = b.startNow === 'true' ? 'running' : scheduled && !isNaN(+scheduled) ? 'scheduled' : 'draft';
  const k = await get(`insert into campaigns (name, channel_id, template_id, params, status, scheduled_at, rate_per_min, created_by, started_at)
    values (?,?,?,?,?,?,?,?, ${status === 'running' ? 'now()' : 'null'}) returning id`, b.name, channel.id, tpl.id, JSON.stringify(params), status,
    scheduled && !isNaN(+scheduled) ? scheduled.toISOString() : null, Math.max(1, Math.min(600, +b.ratePerMin || 30)), u.id);
  await all('insert into campaign_recipients (campaign_id, contact_id) select ?, unnest(?::bigint[]) on conflict do nothing', k.id, [...ids]);
  await audit(u.id, 'create', 'campaign', k.id, { recipients: ids.size, imported, invalid });
  if (status === 'running') await tick(); // começa a enviar já, sem esperar o próximo minuto
  return c.json({ id: k.id, recipients: ids.size, imported, invalid, status });
});
app.post('/api/campaigns/:id/:action', async (c) => {
  const u = await auth(c, 'campanhas.gerenciar'); const action = c.req.param('action');
  const map: Record<string, [string[], string]> = { start: [['draft', 'paused', 'scheduled'], 'running'], pause: [['running', 'scheduled'], 'paused'], cancel: [['draft', 'paused', 'scheduled', 'running'], 'canceled'] };
  if (!map[action]) throw fail(404, 'ação inválida');
  const k = await get('select * from campaigns where id = ?', +c.req.param('id'));
  if (!k) throw fail(404, 'campanha não encontrada');
  const [from, to] = map[action];
  if (!from.includes(k.status)) throw fail(409, `não é possível ${action} uma campanha "${k.status}"`);
  await all(`update campaigns set status = ?, started_at = coalesce(started_at, ${to === 'running' ? 'now()' : 'null'}) where id = ?`, to, k.id);
  if (to === 'canceled') await all("update campaign_recipients set status = 'skipped', error = 'cancelada' where campaign_id = ? and status = 'pending'", k.id);
  await audit(u.id, action, 'campaign', k.id);
  if (to === 'running') await tick();
  return c.json({ ok: true, status: to });
});


}
