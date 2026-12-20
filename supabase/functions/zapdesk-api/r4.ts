import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ Chat interno ============
function roomFor(user: any, target: string) {
  if (target === 'geral') return 'geral';
  const other = +String(target).replace('dm:', '');
  if (!other || other === user.id) throw fail(400, 'sala inválida');
  const [a, b] = [user.id, other].sort((x, y) => x - y);
  return `dm:${a}:${b}`;
}
app.get('/api/team/users', async (c) => {
  const u = await auth(c);
  return c.json((await all('select id, name, role, status from users where active = 1 order by name')).filter(x => x.id !== u.id));
});
app.get('/api/team/messages', async (c) => {
  const u = await auth(c); const room = roomFor(u, c.req.query('room') || 'geral');
  return c.json((await all('select m.*, u.name user_name from team_messages m join users u on u.id = m.user_id where m.room = ? order by m.id desc limit 200', room)).reverse());
});
app.post('/api/team/messages', async (c) => {
  const u = await auth(c); const b = await body(c); const room = roomFor(u, b.room || 'geral');
  const text = String(b.body || '').trim();
  if (!text) throw fail(400, 'mensagem vazia');
  const ref = text.match(/#(\d+)/);
  const convRef = ref && await get('select id from conversations where id = ?', +ref[1]) ? +ref[1] : null;
  const r = await get('insert into team_messages (room, user_id, body, conversation_ref) values (?,?,?,?) returning id', room, u.id, text, convRef);
  const msg = await get('select m.*, u.name user_name from team_messages m join users u on u.id = m.user_id where m.id = ?', r.id);
  if (room === 'geral') emit(['all'], 'team:message', msg);
  else { const [, a, bb] = room.split(':'); emit([`user:${a}`, `user:${bb}`], 'team:message', msg); }
  return c.json(msg);
});


}
