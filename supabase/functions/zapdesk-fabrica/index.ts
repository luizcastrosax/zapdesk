// ZapDesk → Fábrica Horizontal: o atendente manda pedidos (mockup, ajuste de arte, recado) da conversa para o painel da Fábrica.
// Usa o mesmo login do ZapDesk (token assinado com zapdesk.settings.jwt_secret). A regra fica no banco: zapdesk.fabrica_enviar.
import postgres from 'npm:postgres@3.4.5';
import { jwtVerify } from 'npm:jose@5.9.6';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 20, types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) } } });
const ORIGINS = ['https://luizcastrosax.github.io', 'http://localhost:3000', 'http://127.0.0.1:3000'];
let segredo: Uint8Array | null = null;

function resp(req: Request, status: number, data: unknown) {
  const o = req.headers.get('origin') || '';
  return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' } });
}
async function usuario(req: Request) {
  const h = req.headers.get('authorization') || '';
  if (!h.startsWith('Bearer ')) throw Object.assign(new Error('não autenticado'), { status: 401 });
  if (!segredo) { const r = await sql`select value from zapdesk.settings where key = 'jwt_secret'`; segredo = new TextEncoder().encode(r[0]?.value || ''); }
  try { const { payload } = await jwtVerify(h.slice(7), segredo); return Number(payload.sub); }
  catch { throw Object.assign(new Error('sessão inválida'), { status: 401 }); }
}
async function podeVer(uid: number, conv: number) {
  const r = await sql`select 1 from zapdesk.users u join zapdesk.conversations c on c.id = ${conv}
    where u.id = ${uid} and u.active = 1 and (u.role in ('admin','supervisor') or c.assignee_id = u.id
      or exists (select 1 from zapdesk.user_departments d where d.user_id = u.id and d.department_id = c.department_id))`;
  if (!r.length) throw Object.assign(new Error('sem acesso a esta conversa'), { status: 403 });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return resp(req, 204, null);
  try {
    const url = new URL(req.url);
    const uid = await usuario(req);
    const m = url.pathname.match(/\/conversa\/(\d+)$/);
    if (req.method === 'GET' && m) {
      await podeVer(uid, +m[1]);
      const r = await sql`select zapdesk.fabrica_da_conversa(${+m[1]}) as l`;
      return resp(req, 200, r[0].l);
    }
    if (req.method === 'POST' && url.pathname.endsWith('/enviar')) {
      const b = await req.json().catch(() => ({}));
      const r = await sql`select zapdesk.fabrica_enviar(${uid}, ${Number(b.conversationId) || 0}, ${String(b.tipo || '')}, ${String(b.texto || '').slice(0, 2000)}) as r`;
      return resp(req, 200, r[0].r);
    }
    return resp(req, 404, { error: 'rota não encontrada' });
  } catch (e: any) {
    const msg = e?.status ? e.message : String(e?.message || 'erro').replace(/^.*?ERROR:\s*/, '');
    if (!e?.status) console.error(e);
    return resp(req, e?.status || 400, { error: msg });
  }
});
