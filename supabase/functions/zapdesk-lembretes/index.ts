// ZapDesk · lembretes grátis (só administrador). As regras ficam no banco (zapdesk.lembretes_*); aqui só lista e registra o toque.
import postgres from 'npm:postgres@3.4.5';
import { jwtVerify } from 'npm:jose@5.9.6';

const num = { to: 20, from: [20, 1700], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) };
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 20, connection: { search_path: 'zapdesk' }, types: { bigint: num } });
const ORIGEM = 'https://luizcastrosax.github.io';
class Erro extends Error { constructor(public status: number, m: string) { super(m); } }

async function admin(req: Request) {
  const [s] = await sql`select value from settings where key = 'jwt_secret'`;
  let sub = 0;
  try { sub = Number((await jwtVerify((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''), new TextEncoder().encode(s.value), { algorithms: ['HS256'] })).payload.sub); }
  catch { throw new Erro(401, 'faça login de novo'); }
  const [u] = await sql`select role from users where id = ${sub} and active = 1`;
  if (u?.role !== 'admin') throw new Erro(403, 'só o administrador usa os lembretes');
}

const listar = async () => {
  const [devidos, abertos, agenda, pessoas, [cfg]] = await Promise.all([
    sql`select * from lembretes_devidos()`,
    sql`select f.chave, f.tipo, f.texto, f.conversation_id, f.em, k.name cliente, k.wa_id from lembretes_feitos f join contacts k on k.id = f.contact_id where f.status = 'aberto' and f.em > now() - interval '2 days' order by f.em desc`,
    sql`select * from lembretes_summit_agenda() where ate > now() order by quando`,
    sql`select contact_id, name cliente, wa_id, anuncio from lembretes_summit_pessoas order by anuncio desc, name`,
    sql`select value from settings where key = 'lembretes_auto'`]);
  return { devidos, abertos, agenda, pessoas, auto: cfg?.value === '1' };
};

// Registra o item só se ele ainda estiver na hora: o texto vem do banco, nunca do navegador.
async function marcar(chave: string, status: 'aberto' | 'pulado') {
  const [f] = await sql`insert into lembretes_feitos (chave, contact_id, conversation_id, tipo, texto, status) select chave, contact_id, conversation_id, tipo, texto, ${status} from lembretes_devidos() where chave = ${chave} on conflict do nothing returning chave`;
  if (!f) throw new Erro(409, 'esse lembrete já foi enviado ou mudou; atualize a lista');
}

Deno.serve(async req => {
  const cors = { 'Access-Control-Allow-Origin': ORIGEM, 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Cache-Control': 'no-store' };
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const ok = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  try {
    if (req.method !== 'POST') throw new Erro(405, 'método inválido');
    await admin(req);
    const b = await req.json().catch(() => ({})), rota = new URL(req.url).pathname.split('/').pop(), chave = String(b.chave || '');
    if (rota === 'listar') return ok(await listar());
    if (rota === 'abrir') { await marcar(chave, 'aberto'); return ok({ ok: true }); }
    if (rota === 'pular') { await marcar(chave, 'pulado'); return ok({ ok: true }); }
    if (rota === 'confirmar') { await sql`update lembretes_feitos set status = 'enviado', em = now() where chave = ${chave} and status = 'aberto'`; return ok({ ok: true }); }
    if (rota === 'voltar') { await sql`delete from lembretes_feitos where chave = ${chave} and status = 'aberto'`; return ok({ ok: true }); }
    if (rota === 'nunca') { await sql`insert into lembretes_nunca (contact_id) select id from contacts where id = ${Number(b.contact_id) || 0} on conflict do nothing`; return ok({ ok: true }); }
    if (rota === 'auto') { await sql`update settings set value = ${b.ligado === true ? '1' : '0'} where key = 'lembretes_auto'`; return ok({ auto: b.ligado === true }); }
    throw new Erro(404, 'rota inexistente');
  } catch (e) {
    if (!(e instanceof Erro)) console.error('[lembretes]', e);
    return ok({ error: e instanceof Erro ? e.message : 'não foi possível agora; tente de novo' }, e instanceof Erro ? e.status : 500);
  }
});
