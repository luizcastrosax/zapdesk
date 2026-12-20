// ZapDesk API — Supabase Edge Function. Mesmas rotas do servidor Node original.
import { Hono, type Context } from 'npm:hono@4.6.14';
import { cors } from 'npm:hono@4.6.14/cors';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
import r0 from './r0.ts';
import r1 from './r1.ts';
import r2 from './r2.ts';
import r3 from './r3.ts';
import r4 from './r4.ts';
import r5 from './r5.ts';
import r6 from './r6.ts';
import r7 from './r7.ts';
import r8 from './r8.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;

const app = new Hono().basePath('/zapdesk-api');

// O painel roda no GitHub Pages (ou localmente) e chama esta API de outra origem.
const ORIGINS = ['https://luizcastrosax.github.io', 'http://localhost:3000', 'http://127.0.0.1:3000'];
app.use('/api/*', cors({
  origin: (o) => (ORIGINS.includes(o) ? o : ORIGINS[0]),
  allowHeaders: ['Authorization', 'Content-Type'],
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  exposeHeaders: ['Content-Disposition'],
  maxAge: 86400,
}));

app.onError((e: any, c) => {
  const status = e instanceof C.HttpError ? e.status : (e?.code === '23505' ? 409 : 400);
  if (!(e instanceof C.HttpError)) console.error(e);
  const msg = e?.code === '23505' ? 'registro duplicado' : e?.message || 'erro';
  return c.json({ error: msg }, status as any);
});
app.use('*', async (c, next) => { await next(); await C.flushEmits(); });

async function auth(c: Context, perm?: string) {
  const h = c.req.header('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : c.req.query('token');
  if (!token) throw fail(401, 'não autenticado');
  let user;
  try { user = await C.verifyToken(token); } catch { throw fail(401, 'sessão inválida'); }
  if (perm && !hasPerm(user, perm)) throw fail(403, `sem permissão: ${perm}`);
  return user;
}
const body = async (c: Context) => { try { return await c.req.json(); } catch { return {}; } };
const q = (c: Context) => c.req.query() as Record<string, string>;

// ============ Auth ============
const attempts = new Map<string, { n: number; t: number }>();
app.post('/api/auth/login', async (c) => {
  const ip = c.req.header('x-forwarded-for')?.split(',')[0] || 'x';
  const a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60_000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) throw fail(429, 'muitas tentativas; aguarde 15 minutos');
  const b = await body(c);
  const r = await C.login(b.email, b.password);
  if (!r) { a.n++; attempts.set(ip, a); throw fail(401, 'e-mail ou senha inválidos'); }
  attempts.delete(ip);
  return c.json(r);
});
app.get('/api/auth/me', async (c) => {
  const u = await auth(c);
  const full = await get('select * from users where id = ?', u.id);
  return c.json({ ...(await C.publicUser(full)), realtime: { url: C.SUPABASE_URL, key: C.ANON_KEY, topics: await C.roomsFor(u) } });
});
// Status e "batimento": o painel envia a cada minuto; quem some por 3 min fica offline.
app.post('/api/auth/status', async (c) => {
  const u = await auth(c);
  const s = (await body(c)).status;
  if (!['online', 'away', 'offline'].includes(s)) throw fail(400, 'status inválido');
  const prev = await get('select status from users where id = ?', u.id);
  await all('update users set status = ?, last_seen_at = now() where id = ?', s, u.id);
  if (prev.status !== s) emit(['all'], 'presence', { userId: u.id, status: s });
  if (s === 'online') await C.drainQueue();
  return c.json({ ok: true });
});

r0(app, { auth, body, q });
r1(app, { auth, body, q });
r2(app, { auth, body, q });
r3(app, { auth, body, q });
r4(app, { auth, body, q });
r5(app, { auth, body, q });
r6(app, { auth, body, q });
r7(app, { auth, body, q });
r8(app, { auth, body, q });
app.get('/api/health', (c) => c.json({ ok: true, time: new Date().toISOString() }));
app.all('*', (c) => c.json({ error: 'rota não encontrada' }, 404));

Deno.serve(app.fetch);
