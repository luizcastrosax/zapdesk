import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ Contatos ============
const CONTACT_SELECT = `select * from (select c.*,
  (select coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)), '[]') from contact_tags x join tags t on t.id = x.tag_id where x.contact_id = c.id) tags,
  (select count(*) from conversations v where v.contact_id = c.id) conversations_count,
  (select max(v.last_message_at) from conversations v where v.contact_id = c.id) last_contact_at
  from contacts c) c`;
function contactQuery(f: Record<string, string>) {
  const where: string[] = []; const args: unknown[] = [];
  if (f.q) { const l = `%${f.q}%`; where.push('(c.name ilike ? or c.wa_id ilike ? or c.email ilike ? or c.company ilike ?)'); args.push(l, l, l, l); }
  const tags = String(f.tag || '').split(',').map(Number).filter(Boolean);
  if (tags.length) { where.push('c.id in (select contact_id from contact_tags where tag_id = any(?::bigint[]))'); args.push(tags); }
  if (f.blocked === '1') where.push('c.blocked = 1');
  return { where: where.length ? 'where ' + where.join(' and ') : '', args };
}
app.get('/api/contacts', async (c) => {
  await auth(c); const f = q(c); const { where, args } = contactQuery(f);
  const limit = Math.min(+f.limit || 100, 500); const offset = +f.offset || 0;
  const total = (await get(`select count(*) n from contacts c ${where}`, ...args)).n;
  const rows = await all(`${CONTACT_SELECT} ${where} order by coalesce(last_contact_at, created_at) desc limit ? offset ?`, ...args, limit, offset);
  return c.json({ total, rows });
});
app.get('/api/contacts/export', async (c) => {
  const u = await auth(c, 'contatos.exportar'); const { where, args } = contactQuery(q(c));
  const rows = (await all(`${CONTACT_SELECT} ${where} order by name`, ...args)).map(r => ({ ...r, etiquetas: r.tags.map((t: any) => t.name).join(', ') }));
  await audit(u.id, 'export', 'contacts', null, { count: rows.length });
  return new Response(C.toCsv(rows, ['name', 'wa_id', 'email', 'company', 'etiquetas', 'created_at']), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="contatos.csv"' } });
});
app.get('/api/contacts/:id', async (c) => {
  await auth(c);
  const ct = await get(`${CONTACT_SELECT} where c.id = ?`, +c.req.param('id'));
  if (!ct) throw fail(404, 'contato não encontrado');
  ct.conversations = await all(`select v.id, v.status, v.created_at, v.last_message_preview, ch.name channel_name, u.name assignee_name
    from conversations v join channels ch on ch.id = v.channel_id left join users u on u.id = v.assignee_id where v.contact_id = ? order by v.id desc`, ct.id);
  ct.deals = await all('select d.id, d.title, d.value_cents, d.status, s.name stage_name from deals d join stages s on s.id = d.stage_id where d.contact_id = ? order by d.id desc', ct.id);
  ct.followups = await all('select * from followups where contact_id = ? order by done, due_at', ct.id);
  return c.json(ct);
});
app.post('/api/contacts', async (c) => {
  const u = await auth(c, 'contatos.editar'); const b = await body(c);
  const waId = C.normalizePhone(b.wa_id);
  if (!waId) throw fail(400, 'telefone inválido');
  if (await get('select 1 from contacts where wa_id = ?', waId)) throw fail(409, 'contato já existe');
  const r = await get('insert into contacts (wa_id, name, email, company, notes) values (?,?,?,?,?) returning id', waId, b.name || null, b.email || null, b.company || null, b.notes || null);
  for (const t of b.tagIds || []) await all('insert into contact_tags values (?,?) on conflict do nothing', r.id, +t);
  await audit(u.id, 'create', 'contact', r.id);
  return c.json({ id: r.id });
});
app.put('/api/contacts/:id', async (c) => {
  const u = await auth(c, 'contatos.editar'); const b = await body(c);
  const ct = await get('select * from contacts where id = ?', +c.req.param('id'));
  if (!ct) throw fail(404, 'contato não encontrado');
  await all('update contacts set name = ?, email = ?, company = ?, notes = ?, blocked = ? where id = ?',
    b.name ?? ct.name, b.email ?? ct.email, b.company ?? ct.company, b.notes ?? ct.notes, b.blocked != null ? (b.blocked ? 1 : 0) : ct.blocked, ct.id);
  if (Array.isArray(b.tagIds)) {
    await all('delete from contact_tags where contact_id = ?', ct.id);
    for (const t of b.tagIds) await all('insert into contact_tags values (?,?) on conflict do nothing', ct.id, +t);
  }
  await audit(u.id, 'update', 'contact', ct.id);
  return c.json({ ok: true });
});
app.post('/api/contacts/import', async (c) => {
  const u = await auth(c, 'contatos.editar');
  const form = await c.req.parseBody();
  if (!(form.file instanceof File)) throw fail(400, 'envie um arquivo CSV');
  const rows = C.parseCsv(await (form.file as File).text());
  const extraTag = +(form.tagId as string) || null;
  let created = 0, updated = 0, invalid = 0;
  const tagByName = async (name: string) => {
    const n = name.trim(); if (!n) return null;
    const t = await get('select id from tags where name = ?', n);
    return t ? t.id : (await get('insert into tags (name) values (?) returning id', n)).id;
  };
  for (const row of rows) {
    const waId = C.normalizePhone(row.telefone || row.whatsapp || row.phone || row.celular);
    if (!waId) { invalid++; continue; }
    const ex = await get('select id from contacts where wa_id = ?', waId);
    let id;
    if (ex) {
      id = ex.id;
      await all(`update contacts set name = coalesce(nullif(?, ''), name), email = coalesce(nullif(?, ''), email), company = coalesce(nullif(?, ''), company) where id = ?`,
        row.nome || row.name || '', row.email || '', row.empresa || row.company || '', id);
      updated++;
    } else {
      id = (await get('insert into contacts (wa_id, name, email, company) values (?,?,?,?) returning id', waId, row.nome || row.name || null, row.email || null, row.empresa || row.company || null)).id;
      created++;
    }
    const tags = [];
    for (const n of String(row.etiquetas || row.tags || '').split('|')) { const t = await tagByName(n); if (t) tags.push(t); }
    if (extraTag) tags.push(extraTag);
    for (const t of tags) await all('insert into contact_tags values (?,?) on conflict do nothing', id, t);
  }
  await audit(u.id, 'import', 'contacts', null, { created, updated, invalid });
  return c.json({ created, updated, invalid, total: rows.length });
});
app.post('/api/contacts/:id/start', async (c) => {
  const u = await auth(c); const b = await body(c);
  const contact = await get('select * from contacts where id = ?', +c.req.param('id'));
  if (!contact) throw fail(404, 'contato não encontrado');
  const channel = await get('select * from channels where id = ? and active = 1', +b.channelId);
  if (!channel) throw fail(400, 'canal inválido');
  let conv = await C.findActiveConversation(contact.id, channel.id);
  if (!conv) { conv = await C.openConversation(contact, channel, 'open'); await all('update conversations set assignee_id = ? where id = ?', u.id, conv.id); }
  const full = await C.getConversation(conv.id);
  if (b.templateId || b.body) await C.sendMessage(full, u, { body: b.body, templateId: b.templateId, params: b.params || [] });
  return c.json(await C.getConversation(conv.id));
});


}
