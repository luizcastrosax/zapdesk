import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ CRM ============
const DEAL_SELECT = `select d.*, s.name stage_name, s.kind stage_kind, s.probability, c.name contact_name, c.wa_id, u.name owner_name,
  (select min(f.due_at) from followups f where f.deal_id = d.id and f.done = 0) next_followup,
  (select max(e.created_at) from deal_events e where e.deal_id = d.id) last_activity
  from deals d join stages s on s.id = d.stage_id left join contacts c on c.id = d.contact_id left join users u on u.id = d.owner_id`;
const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
async function dealEvent(dealId: number, userId: number, kind: string, text: string) {
  await all('insert into deal_events (deal_id, user_id, kind, body) values (?,?,?,?)', dealId, userId, kind, text);
  await all('update deals set updated_at = now() where id = ?', dealId);
}
async function loadDeal(c: Context, u: any) {
  const d = await get(`${DEAL_SELECT} where d.id = ?`, +c.req.param('id')!);
  if (!d) throw fail(404, 'oportunidade não encontrada');
  if (!hasPerm(u, 'crm.ver_todos') && d.owner_id && d.owner_id !== u.id) throw fail(403, 'oportunidade de outro vendedor');
  return d;
}
const firstPipeline = async () => (await get('select min(id) id from pipelines')).id;
app.get('/api/pipelines', async (c) => {
  await auth(c, 'crm.usar');
  const ps = await all('select * from pipelines order by id');
  for (const p of ps) p.stages = await all('select * from stages where pipeline_id = ? order by position', p.id);
  return c.json(ps);
});
app.post('/api/pipelines', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  if (!b.name) throw fail(400, 'nome obrigatório');
  const p = await get('insert into pipelines (name) values (?) returning id', b.name);
  const list = b.stages?.length ? b.stages : [{ name: 'Novo', probability: 10 }, { name: 'Em andamento', probability: 50 },
    { name: 'Ganho', probability: 100, kind: 'won' }, { name: 'Perdido', probability: 0, kind: 'lost' }];
  for (const [i, s] of list.entries()) await all('insert into stages (pipeline_id, name, position, probability, kind) values (?,?,?,?,?)', p.id, s.name, i + 1, s.probability || 0, s.kind || 'open');
  return c.json({ id: p.id });
});
app.put('/api/stages/:id', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  const s = await get('select * from stages where id = ?', +c.req.param('id'));
  if (!s) throw fail(404, 'etapa não encontrada');
  await all('update stages set name = ?, probability = ?, position = ? where id = ?', b.name ?? s.name, b.probability ?? s.probability, b.position ?? s.position, s.id);
  return c.json({ ok: true });
});
app.post('/api/pipelines/:id/stages', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c); const pid = +c.req.param('id');
  const pos = (await get("select coalesce(max(position),0)+1 p from stages where pipeline_id = ? and kind = 'open'", pid)).p;
  await all('update stages set position = position + 1 where pipeline_id = ? and position >= ?', pid, pos);
  const r = await get('insert into stages (pipeline_id, name, position, probability) values (?,?,?,?) returning id', pid, b.name || 'Nova etapa', pos, +b.probability || 0);
  return c.json({ id: r.id });
});
app.get('/api/deals', async (c) => {
  const u = await auth(c, 'crm.usar'); const f = q(c);
  const where = ['d.pipeline_id = ?']; const args: unknown[] = [+f.pipeline || await firstPipeline()];
  if (!hasPerm(u, 'crm.ver_todos')) { where.push('(d.owner_id = ? or d.owner_id is null)'); args.push(u.id); }
  else if (f.owner) { where.push('d.owner_id = ?'); args.push(+f.owner); }
  if (f.q) { where.push('(d.title ilike ? or c.name ilike ?)'); args.push(`%${f.q}%`, `%${f.q}%`); }
  if (f.status) { where.push('d.status = ?'); args.push(f.status); }
  return c.json(await all(`${DEAL_SELECT} where ${where.join(' and ')} order by d.updated_at desc`, ...args));
});
app.get('/api/deals/:id', async (c) => {
  const u = await auth(c, 'crm.usar'); const d = await loadDeal(c, u);
  d.events = await all('select e.*, u.name user_name from deal_events e left join users u on u.id = e.user_id where e.deal_id = ? order by e.id desc', d.id);
  d.followups = await all('select f.*, u.name owner_name from followups f left join users u on u.id = f.owner_id where f.deal_id = ? order by f.done, f.due_at', d.id);
  return c.json(d);
});
app.post('/api/deals', async (c) => {
  const u = await auth(c, 'crm.usar'); const b = await body(c);
  if (!b.title) throw fail(400, 'título obrigatório');
  const pid = +b.pipelineId || await firstPipeline();
  const stage = b.stageId ? await get('select * from stages where id = ? and pipeline_id = ?', +b.stageId, pid)
    : await get("select * from stages where pipeline_id = ? and kind = 'open' order by position limit 1", pid);
  if (!stage) throw fail(400, 'etapa inválida');
  const r = await get(`insert into deals (title, contact_id, pipeline_id, stage_id, owner_id, value_cents, expected_close) values (?,?,?,?,?,?,?) returning id`,
    b.title, b.contactId || null, pid, stage.id, b.ownerId || u.id, Math.round((+b.value || 0) * 100), b.expectedClose || null);
  await dealEvent(r.id, u.id, 'status', `Oportunidade criada em "${stage.name}"`);
  await audit(u.id, 'create', 'deal', r.id);
  emit(['all'], 'deal:update', { id: r.id });
  return c.json({ id: r.id });
});
app.put('/api/deals/:id', async (c) => {
  const u = await auth(c, 'crm.usar'); const d = await loadDeal(c, u); const b = await body(c);
  const value = b.value != null ? Math.round(+b.value * 100) : d.value_cents;
  if (value !== d.value_cents) await dealEvent(d.id, u.id, 'value', `Valor alterado de ${brl(d.value_cents)} para ${brl(value)}`);
  await all('update deals set title = ?, contact_id = ?, owner_id = ?, value_cents = ?, expected_close = ?, updated_at = now() where id = ?',
    b.title ?? d.title, b.contactId !== undefined ? b.contactId : d.contact_id, b.ownerId ?? d.owner_id, value, b.expectedClose !== undefined ? b.expectedClose : d.expected_close, d.id);
  emit(['all'], 'deal:update', { id: d.id });
  return c.json({ ok: true });
});
app.post('/api/deals/:id/move', async (c) => {
  const u = await auth(c, 'crm.usar'); const d = await loadDeal(c, u); const b = await body(c);
  const st = await get('select * from stages where id = ? and pipeline_id = ?', +b.stageId, d.pipeline_id);
  if (!st) throw fail(400, 'etapa inválida');
  if (st.id === d.stage_id) return c.json({ ok: true });
  const status = st.kind === 'open' ? 'open' : st.kind;
  if (status === 'lost' && !b.lostReason && !d.lost_reason) throw fail(422, 'informe o motivo da perda');
  await all(`update deals set stage_id = ?, status = ?, closed_at = ${status === 'open' ? 'null' : 'now()'}, lost_reason = coalesce(?, lost_reason), updated_at = now() where id = ?`,
    st.id, status, b.lostReason || null, d.id);
  await dealEvent(d.id, u.id, 'stage', `Movida de "${d.stage_name}" para "${st.name}"${b.lostReason ? ` — motivo: ${b.lostReason}` : ''}`);
  await audit(u.id, 'move', 'deal', d.id, { from: d.stage_id, to: st.id });
  emit(['all'], 'deal:update', { id: d.id });
  return c.json({ ok: true });
});
app.post('/api/deals/:id/events', async (c) => {
  const u = await auth(c, 'crm.usar'); const d = await loadDeal(c, u); const b = await body(c);
  if (!b.body) throw fail(400, 'descrição obrigatória');
  await dealEvent(d.id, u.id, ['note', 'call', 'meeting', 'email'].includes(b.kind) ? b.kind : 'note', b.body);
  return c.json({ ok: true });
});
app.delete('/api/deals/:id', async (c) => {
  const u = await auth(c, 'crm.usar'); const d = await loadDeal(c, u);
  if (!hasPerm(u, 'crm.ver_todos')) throw fail(403, 'apenas gestores excluem');
  await all('delete from deals where id = ?', d.id);
  await audit(u.id, 'delete', 'deal', d.id, { title: d.title });
  return c.json({ ok: true });
});
app.get('/api/followups', async (c) => {
  const u = await auth(c, 'crm.usar'); const f = q(c);
  const everyone = hasPerm(u, 'crm.ver_todos') && f.all === '1';
  const where = [everyone ? 'true' : 'f.owner_id = ?']; const args = everyone ? [] : [u.id];
  if (f.done !== '1') where.push('f.done = 0');
  return c.json(await all(`select f.*, c.name contact_name, c.wa_id, d.title deal_title, u.name owner_name
    from followups f left join contacts c on c.id = f.contact_id left join deals d on d.id = f.deal_id left join users u on u.id = f.owner_id
    where ${where.join(' and ')} order by f.done, f.due_at limit 300`, ...args));
});
app.post('/api/followups', async (c) => {
  const u = await auth(c, 'crm.usar'); const b = await body(c);
  const due = new Date(b.dueAt);
  if (!b.title || isNaN(+due)) throw fail(400, 'título e data obrigatórios');
  let contactId = b.contactId || null;
  if (b.dealId && !contactId) contactId = (await get('select contact_id from deals where id = ?', +b.dealId))?.contact_id || null;
  const r = await get('insert into followups (title, due_at, contact_id, deal_id, owner_id) values (?,?,?,?,?) returning id', b.title, due.toISOString(), contactId, b.dealId || null, b.ownerId || u.id);
  if (b.dealId) await dealEvent(+b.dealId, u.id, 'note', `Follow-up agendado: ${b.title}`);
  return c.json({ id: r.id });
});
app.post('/api/followups/:id/done', async (c) => {
  const u = await auth(c, 'crm.usar'); const b = await body(c);
  const f = await get('select * from followups where id = ?', +c.req.param('id'));
  if (!f) throw fail(404, 'não encontrado');
  await all('update followups set done = ? where id = ?', b.done === false ? 0 : 1, f.id);
  if (f.deal_id && b.done !== false) await dealEvent(f.deal_id, u.id, 'note', `Follow-up concluído: ${f.title}`);
  return c.json({ ok: true });
});


}
