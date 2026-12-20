import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ Inbox ============
async function loadConv(c: Context, user: any) {
  const conv = await C.getConversation(+c.req.param('id')!);
  if (!conv) throw fail(404, 'conversa não encontrada');
  if (!(await C.canAccess(user, conv))) throw fail(403, 'sem acesso a esta conversa');
  return conv;
}
app.get('/api/conversations', async (c) => c.json(await C.listConversations(await auth(c), q(c))));
app.get('/api/conversations/counts', async (c) => {
  const u = await auth(c);
  const list = await C.listConversations(u, {});
  return c.json({ mine: list.filter(x => x.assignee_id === u.id).length, queue: list.filter(x => x.status === 'queued').length,
    pending: list.filter(x => x.status === 'pending').length, open: list.length });
});
app.get('/api/conversations/:id', async (c) => c.json(await loadConv(c, await auth(c))));
app.get('/api/conversations/:id/messages', async (c) => {
  const conv = await loadConv(c, await auth(c));
  return c.json(await C.listMessages(conv.id, +(c.req.query('before') || 0) || null));
});
app.post('/api/conversations/:id/read', async (c) => {
  const conv = await loadConv(c, await auth(c));
  await all('update conversations set unread = 0 where id = ?', conv.id);
  return c.json({ ok: true });
});
app.post('/api/conversations/:id/messages', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u); const b = await body(c);
  if (!b.body && !b.templateId && !b.mediaUrl) throw fail(400, 'mensagem vazia');
  return c.json(await C.sendMessage(conv, u, b));
});
app.post('/api/conversations/:id/media', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u);
  const form = await c.req.parseBody();
  const file = form.file as File;
  if (!(file instanceof File)) throw fail(400, 'arquivo ausente');
  if (file.size > 16 * 1024 * 1024) throw fail(400, 'arquivo acima de 16 MB');
  const mime = file.type || 'application/octet-stream';
  const type = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document';
  const mediaUrl = await C.uploadMedia(file);
  return c.json(await C.sendMessage(conv, u, { type, body: (form.caption as string) || file.name, mediaUrl, mime }));
});
app.post('/api/conversations/:id/notes', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u); const b = await body(c);
  if (!b.body) throw fail(400, 'nota vazia');
  return c.json(await C.addNote(conv, u, b.body));
});
app.post('/api/conversations/:id/assign-me', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u);
  if (conv.assignee_id && conv.assignee_id !== u.id && !hasPerm(u, 'inbox.transferir')) throw fail(403, 'conversa já tem dono');
  await all("update conversations set assignee_id = ?, status = 'open' where id = ?", u.id, conv.id);
  await C.systemMessage(conv.id, `${u.name} assumiu o atendimento.`);
  const up = await C.getConversation(conv.id);
  emitConversation(up, 'conversation:assigned');
  return c.json(up);
});
app.post('/api/conversations/:id/transfer', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u);
  if (conv.assignee_id !== u.id && !hasPerm(u, 'inbox.transferir')) throw fail(403, 'só o responsável ou supervisor transfere');
  return c.json(await C.transfer(conv, u, await body(c)));
});
app.post('/api/conversations/:id/status', async (c) => {
  const u = await auth(c);
  return c.json(await C.setStatus(await loadConv(c, u), u, (await body(c)).status));
});
app.post('/api/conversations/:id/priority', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u); const p = (await body(c)).priority;
  if (!['low', 'normal', 'high', 'urgent'].includes(p)) throw fail(400, 'prioridade inválida');
  await all('update conversations set priority = ? where id = ?', p, conv.id);
  const up = await C.getConversation(conv.id); emitConversation(up);
  return c.json(up);
});
app.put('/api/conversations/:id/tags', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u);
  const ids = ((await body(c)).tagIds || []).map(Number);
  await all('delete from conversation_tags where conversation_id = ?', conv.id);
  for (const t of ids) {
    await all('insert into conversation_tags values (?, ?) on conflict do nothing', conv.id, t);
    await all('insert into contact_tags values (?, ?) on conflict do nothing', conv.contact_id, t);
  }
  const up = await C.getConversation(conv.id); emitConversation(up);
  return c.json(up);
});
app.post('/api/conversations/:id/rating', async (c) => {
  const conv = await loadConv(c, await auth(c));
  await all('update conversations set rating = ? where id = ?', Math.max(1, Math.min(5, +(await body(c)).rating || 0)), conv.id);
  return c.json({ ok: true });
});
app.get('/api/scheduled', async (c) => {
  const u = await auth(c); const mine = !hasPerm(u, 'inbox.ver_todos');
  return c.json(await all(`select s.*, ct.name contact_name, ct.wa_id, us.name author_name, t.name template_name
    from scheduled_messages s join conversations c on c.id = s.conversation_id join contacts ct on ct.id = c.contact_id
    left join users us on us.id = s.created_by left join templates t on t.id = s.template_id
    ${mine ? 'where s.created_by = ?' : ''} order by s.send_at desc limit 300`, ...(mine ? [u.id] : [])));
});
app.post('/api/conversations/:id/schedule', async (c) => {
  const u = await auth(c); const conv = await loadConv(c, u); const b = await body(c);
  const when = new Date(b.sendAt);
  if (isNaN(+when) || +when < Date.now() - 60_000) throw fail(400, 'data/hora inválida');
  if (!b.body && !b.templateId) throw fail(400, 'mensagem vazia');
  const r = await get(`insert into scheduled_messages (conversation_id, body, template_id, params, send_at, created_by) values (?,?,?,?,?,?) returning id`,
    conv.id, b.body || null, b.templateId || null, JSON.stringify(b.params || []), when.toISOString(), u.id);
  await C.systemMessage(conv.id, `${u.name} agendou uma mensagem para ${when.toLocaleString('pt-BR', { timeZone: C.TZ })}.`);
  await audit(u.id, 'schedule', 'scheduled_message', r.id);
  return c.json({ id: r.id });
});
app.delete('/api/scheduled/:id', async (c) => {
  const u = await auth(c);
  const s = await get('select * from scheduled_messages where id = ?', +c.req.param('id'));
  if (!s) throw fail(404, 'não encontrado');
  if (s.created_by !== u.id && !hasPerm(u, 'inbox.ver_todos')) throw fail(403, 'sem permissão');
  await all("update scheduled_messages set status = 'canceled' where id = ? and status = 'pending'", s.id);
  return c.json({ ok: true });
});


}
