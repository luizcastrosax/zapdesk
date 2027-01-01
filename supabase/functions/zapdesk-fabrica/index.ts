// ZapDesk ↔ Radar Horizontal: (1) entrar no ZapDesk com a conta do Radar; (2) mandar pedidos da conversa para o painel da Fábrica.
// Usa o mesmo login do ZapDesk (token assinado com zapdesk.settings.jwt_secret). A regra fica no banco: zapdesk.fabrica_enviar.
import postgres from 'npm:postgres@3.4.5';
import { jwtVerify, SignJWT } from 'npm:jose@5.9.6';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 20, types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) } } });
const ORIGINS = ['https://luizcastrosax.github.io', 'http://localhost:3000', 'http://127.0.0.1:3000'];
let segredo: Uint8Array | null = null;

function resp(req: Request, status: number, data: unknown) {
  const o = req.headers.get('origin') || '';
  return new Response(status === 204 ? null : JSON.stringify(data), { status, headers: {
    'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' } });
}
async function chave() {
  if (!segredo) { const r = await sql`select value from zapdesk.settings where key = 'jwt_secret'`; segredo = new TextEncoder().encode(r[0]?.value || ''); }
  return segredo;
}
// Login único: quem está logado no Radar (mesmo navegador) entra no ZapDesk sem outra senha.
async function entrarRadar(req: Request) {
  const b = await req.json().catch(() => ({}));
  const at = String(b.access_token || '');
  if (!at) throw Object.assign(new Error('sem sessão do Radar'), { status: 401 });
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/user`, { headers: { apikey: Deno.env.get('SUPABASE_ANON_KEY')!, Authorization: 'Bearer ' + at } });
  if (!r.ok) throw Object.assign(new Error('sessão do Radar expirada'), { status: 401 });
  const rid = (await r.json()).id as string;
  let [u] = await sql`select id, role from zapdesk.users where radar_id = ${rid} and active = 1`;
  if (!u) { await sql`select zapdesk.sync_radar_user(${rid}::uuid)`; [u] = await sql`select id, role from zapdesk.users where radar_id = ${rid} and active = 1`; }
  if (!u) throw Object.assign(new Error('seu usuário do Radar não tem acesso ao atendimento'), { status: 403 });
  const token = await new SignJWT({ role: u.role }).setProtectedHeader({ alg: 'HS256' }).setSubject(String(u.id)).setIssuedAt().setExpirationTime('12h').sign(await chave());
  return { token };
}
// Administrador fica logado: cada abertura do app troca o token por outro de 30 dias. Senha trocada depois do login encerra a renovação.
async function manter(req: Request) {
  let p: any;
  try { ({ payload: p } = await jwtVerify((req.headers.get('authorization') || '').replace(/^Bearer /, ''), await chave(), { algorithms: ['HS256'] })); }
  catch { throw Object.assign(new Error('sessão inválida'), { status: 401 }); }
  const [u] = await sql`select id, role, extract(epoch from sessao_desde)::int8 desde from zapdesk.users where id = ${Number(p.sub)} and active = 1`;
  if (!u) throw Object.assign(new Error('usuário inativo'), { status: 401 });
  if (u.desde && Number(p.iat) < Number(u.desde)) throw Object.assign(new Error('a senha mudou; entre de novo'), { status: 401 });
  if (u.role !== 'admin') return {};
  return { token: await new SignJWT({ role: u.role }).setProtectedHeader({ alg: 'HS256' }).setSubject(String(u.id)).setIssuedAt().setExpirationTime('30d').sign(await chave()) };
}
async function usuario(req: Request) {
  const h = req.headers.get('authorization') || '';
  if (!h.startsWith('Bearer ')) throw Object.assign(new Error('não autenticado'), { status: 401 });
  try { const { payload } = await jwtVerify(h.slice(7), await chave()); return Number(payload.sub); }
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
    if (req.method === 'POST' && url.pathname.endsWith('/entrar-radar')) return resp(req, 200, await entrarRadar(req));
    if (req.method === 'POST' && url.pathname.endsWith('/manter')) return resp(req, 200, await manter(req));
    const uid = await usuario(req);
    const hm = url.pathname.match(/\/historico\/(\d+)$/);
    if (req.method === 'GET' && hm) {
      await podeVer(uid, +hm[1]);
      const r = await sql`select zapdesk.historico_contato(${+hm[1]}) as l`;
      return resp(req, 200, r[0].l);
    }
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
