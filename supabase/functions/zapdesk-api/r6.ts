import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ Administração ============
app.get('/api/departments', async (c) => { await auth(c); return c.json(await all('select * from departments order by name')); });
app.get('/api/tags', async (c) => { await auth(c); return c.json(await all('select * from tags order by name')); });
app.get('/api/quick-replies', async (c) => { await auth(c); return c.json(await all('select * from quick_replies order by shortcut')); });
app.get('/api/templates', async (c) => { await auth(c); return c.json(await all('select t.*, c.name channel_name from templates t left join channels c on c.id = t.channel_id order by t.name')); });
app.get('/api/channels', async (c) => {
  const u = await auth(c);
  return c.json((await all('select * from channels order by id')).map(ch => ({ ...ch, access_token: u.role === 'admin' && ch.access_token ? '••••' + ch.access_token.slice(-4) : undefined })));
});
app.get('/api/users', async (c) => {
  await auth(c);
  const rows = await all('select * from users order by name');
  return c.json(await Promise.all(rows.map(async r => ({ ...(await C.publicUser(r)), active: r.active }))));
});
app.get('/api/permissions', async (c) => { await auth(c); return c.json(C.PERMISSIONS); });
app.post('/api/tags', async (c) => {
  await auth(c); const b = await body(c);
  if (!b.name) throw fail(400, 'nome obrigatório');
  return c.json({ id: (await get('insert into tags (name, color) values (?, ?) returning id', b.name.trim(), b.color || '#8a6d3b')).id });
});
// Configuração do WhatsApp (verificação do webhook e segredo do app da Meta)
app.get('/api/settings/whatsapp', async (c) => {
  await auth(c, 'admin.configurar'); const s = await C.settings();
  return c.json({ verify_token: s.wa_verify_token, app_secret_set: !!s.wa_app_secret });
});
app.put('/api/settings/whatsapp', async (c) => {
  const u = await auth(c, 'admin.configurar'); const b = await body(c);
  if (b.app_secret !== undefined) await all("insert into settings (key, value) values ('wa_app_secret', ?) on conflict (key) do update set value = excluded.value", b.app_secret || null);
  C.resetSettings(); await audit(u.id, 'update', 'settings');
  return c.json({ ok: true });
});
async function saveLinks(userId: number, b: any) {
  if (Array.isArray(b.departments)) {
    await all('delete from user_departments where user_id = ?', userId);
    for (const d of b.departments) await all('insert into user_departments values (?,?) on conflict do nothing', userId, +d);
  }
  if (Array.isArray(b.permissions)) {
    await all('delete from user_permissions where user_id = ?', userId);
    for (const p of b.permissions.filter((p: string) => C.PERMISSIONS.includes(p))) await all('insert into user_permissions values (?,?) on conflict do nothing', userId, p);
  }
}
app.post('/api/users', async (c) => {
  const u = await auth(c, 'admin.configurar'); const b = await body(c);
  if (!b.name || !b.email || !b.password) throw fail(400, 'nome, e-mail e senha obrigatórios');
  if (!['admin', 'supervisor', 'agent'].includes(b.role)) throw fail(400, 'papel inválido');
  const r = await get('insert into users (name, email, password_hash, role, max_concurrent) values (?,?,?,?,?) returning id',
    b.name, b.email.toLowerCase(), C.hashPassword(b.password), b.role, +b.max_concurrent || 8);
  await saveLinks(r.id, b);
  await audit(u.id, 'create', 'user', r.id, { email: b.email, role: b.role });
  return c.json({ id: r.id });
});
app.put('/api/users/:id', async (c) => {
  const me = await auth(c, 'admin.configurar'); const b = await body(c);
  const u = await get('select * from users where id = ?', +c.req.param('id'));
  if (!u) throw fail(404, 'usuário não encontrado');
  if (u.id === me.id && ((b.role && b.role !== 'admin') || b.active === false)) throw fail(400, 'você não pode rebaixar ou desativar a si mesmo');
  await all('update users set name = ?, email = ?, role = ?, max_concurrent = ?, active = ? where id = ?',
    b.name ?? u.name, (b.email ?? u.email).toLowerCase(), b.role ?? u.role, +b.max_concurrent || u.max_concurrent, b.active != null ? (b.active ? 1 : 0) : u.active, u.id);
  if (b.password) await all('update users set password_hash = ? where id = ?', C.hashPassword(b.password), u.id);
  await saveLinks(u.id, b);
  if (b.active === false) await all("update conversations set assignee_id = null, status = 'queued' where assignee_id = ? and status in ('open','pending')", u.id);
  await audit(me.id, 'update', 'user', u.id, { role: b.role, active: b.active });
  return c.json({ ok: true });
});
app.post('/api/departments', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  if (!b.name) throw fail(400, 'nome obrigatório');
  return c.json({ id: (await get('insert into departments (name, color) values (?,?) returning id', b.name, b.color || '#2f7d6d')).id });
});
app.put('/api/departments/:id', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  await all('update departments set name = coalesce(?, name), color = coalesce(?, color) where id = ?', b.name ?? null, b.color ?? null, +c.req.param('id'));
  return c.json({ ok: true });
});
app.delete('/api/departments/:id', async (c) => { await auth(c, 'admin.configurar'); await all('delete from departments where id = ?', +c.req.param('id')); return c.json({ ok: true }); });
const CH_FIELDS = ['name', 'display_phone', 'phone_number_id', 'access_token', 'default_department_id', 'greeting', 'away_message', 'business_hours', 'auto_assign', 'active'];
function channelPayload(b: any, cur: any = {}) {
  return CH_FIELDS.map(f => {
    let v = b[f] !== undefined ? b[f] : cur[f];
    if (f === 'access_token' && typeof b[f] === 'string' && b[f].startsWith('••••')) v = cur[f];
    if (f === 'business_hours' && v && typeof v === 'object') v = JSON.stringify(v);
    if (f === 'auto_assign' || f === 'active') v = v === undefined ? 1 : v ? 1 : 0;
    return v === '' ? null : v ?? null;
  });
}
app.post('/api/channels', async (c) => {
  const u = await auth(c, 'admin.configurar'); const b = await body(c);
  if (!b.name || !b.display_phone) throw fail(400, 'nome e telefone obrigatórios');
  const r = await get(`insert into channels (${CH_FIELDS.join(',')}) values (${CH_FIELDS.map(() => '?').join(',')}) returning id`, ...channelPayload(b));
  await audit(u.id, 'create', 'channel', r.id);
  return c.json({ id: r.id });
});
app.put('/api/channels/:id', async (c) => {
  const u = await auth(c, 'admin.configurar'); const b = await body(c);
  const cur = await get('select * from channels where id = ?', +c.req.param('id'));
  if (!cur) throw fail(404, 'canal não encontrado');
  await all(`update channels set ${CH_FIELDS.map(f => `${f} = ?`).join(', ')} where id = ?`, ...channelPayload(b, cur), cur.id);
  await audit(u.id, 'update', 'channel', cur.id);
  return c.json({ ok: true });
});
app.put('/api/tags/:id', async (c) => { await auth(c, 'admin.configurar'); const b = await body(c); await all('update tags set name = coalesce(?, name), color = coalesce(?, color) where id = ?', b.name ?? null, b.color ?? null, +c.req.param('id')); return c.json({ ok: true }); });
app.delete('/api/tags/:id', async (c) => { await auth(c, 'admin.configurar'); await all('delete from tags where id = ?', +c.req.param('id')); return c.json({ ok: true }); });
app.post('/api/quick-replies', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  let s = String(b.shortcut || '').trim();
  if (!s || !b.body) throw fail(400, 'atalho e texto obrigatórios');
  if (!s.startsWith('/')) s = '/' + s;
  return c.json({ id: (await get('insert into quick_replies (shortcut, body) values (?,?) returning id', s, b.body)).id });
});
app.put('/api/quick-replies/:id', async (c) => { await auth(c, 'admin.configurar'); const b = await body(c); await all('update quick_replies set shortcut = coalesce(?, shortcut), body = coalesce(?, body) where id = ?', b.shortcut ?? null, b.body ?? null, +c.req.param('id')); return c.json({ ok: true }); });
app.delete('/api/quick-replies/:id', async (c) => { await auth(c, 'admin.configurar'); await all('delete from quick_replies where id = ?', +c.req.param('id')); return c.json({ ok: true }); });
app.post('/api/templates', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  if (!b.name || !b.preview) throw fail(400, 'nome e texto obrigatórios');
  const count = new Set(b.preview.match(/\{\{\d+\}\}/g) || []).size;
  return c.json({ id: (await get('insert into templates (channel_id, name, language, preview, params_count) values (?,?,?,?,?) returning id', b.channel_id || null, b.name, b.language || 'pt_BR', b.preview, count)).id });
});
app.delete('/api/templates/:id', async (c) => { await auth(c, 'admin.configurar'); await all('delete from templates where id = ?', +c.req.param('id')); return c.json({ ok: true }); });
app.get('/api/audit', async (c) => { await auth(c, 'admin.configurar'); return c.json(await all('select a.*, u.name user_name from audit_log a left join users u on u.id = a.user_id order by a.id desc limit 300')); });
app.post('/api/queue/redistribute', async (c) => { await auth(c, 'admin.configurar'); await C.drainQueue(); return c.json({ ok: true }); });


}
