// ZapDesk · conta do usuário: trocar a própria senha, senha provisória (admin) e "esqueci minha senha".
// Função separada da zapdesk-api para não mexer no núcleo. Usa o mesmo segredo de sessão (settings.jwt_secret).
import postgres from 'npm:postgres@3.4.5';
import bcrypt from 'npm:bcryptjs@2.4.3';
import { jwtVerify } from 'npm:jose@5.9.6';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 20, connection: { search_path: 'zapdesk' } });
const ORIGENS = ['https://luizcastrosax.github.io', 'https://atendimento.horizontalmodapraia.com', 'https://horizontalmodapraia.com', 'http://localhost:3000', 'http://127.0.0.1:3000'];
const MIN = 6;

class Erro extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function usuario(req: Request) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || new URL(req.url).searchParams.get('token') || '';
  if (!token) throw new Erro(401, 'faça login de novo');
  const [s] = await sql`select value from settings where key = 'jwt_secret'`;
  let sub: number;
  try { sub = Number((await jwtVerify(token, new TextEncoder().encode(s.value), { algorithms: ['HS256'] })).payload.sub); }
  catch { throw new Erro(401, 'sessão expirada, faça login de novo'); }
  const [u] = await sql`select id, name, email, role, active, password_hash, trocar_senha from users where id = ${sub}`;
  if (!u || !u.active) throw new Erro(401, 'usuário inativo');
  return u;
}

// Senha provisória fácil de ditar: sem letras que confundem (0/O, 1/l/I).
function provisoria() {
  const letras = 'abcdefghjkmnpqrstuvwxyz', nums = '23456789', b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, (x, i) => (i < 5 ? letras[x % letras.length] : nums[x % nums.length])).join('');
}

async function rota(req: Request, caminho: string) {
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

  if (caminho === '/status') {
    const u = await usuario(req);
    return { trocar_senha: u.trocar_senha };
  }

  if (caminho === '/trocar') {   // o próprio usuário troca a senha
    const u = await usuario(req);
    const nova = String(b.nova || '');
    if (nova.length < MIN) throw new Erro(400, `a nova senha precisa ter pelo menos ${MIN} caracteres`);
    if (!u.trocar_senha && !bcrypt.compareSync(String(b.atual || ''), u.password_hash)) throw new Erro(400, 'a senha atual não confere');
    if (bcrypt.compareSync(nova, u.password_hash)) throw new Erro(400, 'a nova senha precisa ser diferente da atual');
    await sql`update users set password_hash = ${bcrypt.hashSync(nova, 10)}, trocar_senha = false, pediu_senha_em = null where id = ${u.id}`;
    await sql`insert into audit_log (user_id, action, entity, entity_id, detail) values (${u.id}, 'senha.trocada', 'user', ${u.id}, 'trocou a própria senha')`.catch(() => {});
    return { ok: true };
  }

  if (caminho === '/provisoria') {   // administrador gera uma senha provisória para alguém
    const adm = await usuario(req);
    if (adm.role !== 'admin') throw new Erro(403, 'só o administrador gera senha provisória');
    const [alvo] = await sql`select id, name from users where id = ${Number(b.userId) || 0}`;
    if (!alvo) throw new Erro(404, 'usuário não encontrado');
    const senha = provisoria();
    await sql`update users set password_hash = ${bcrypt.hashSync(senha, 10)}, trocar_senha = true, pediu_senha_em = null where id = ${alvo.id}`;
    await sql`insert into audit_log (user_id, action, entity, entity_id, detail) values (${adm.id}, 'senha.provisoria', 'user', ${alvo.id}, 'gerou senha provisória')`.catch(() => {});
    return { senha, nome: alvo.name };
  }

  if (caminho === '/pedidos') {   // administrador: quem pediu nova senha
    const adm = await usuario(req);
    if (adm.role !== 'admin') throw new Erro(403, 'sem permissão');
    return await sql`select id, pediu_senha_em from users where pediu_senha_em is not null and active = 1`;
  }

  if (caminho === '/ia-estado') {   // atendente de IA desta conversa e se ela está atendendo ou pausada
    await usuario(req);
    const [r] = await sql`select a.nome agente, coalesce(i.estado, 'ia') estado, c.assignee_id from conversations c
      join ia_agentes a on (a.canal_id = c.channel_id or a.canal_real_id = c.channel_id) and a.ativo
      left join ia_conversas i on i.conversation_id = c.id where c.id = ${Number(b.conversationId) || 0}`;
    if (!r) return { agente: null };
    return { agente: r.agente, estado: r.estado === 'ia' && !r.assignee_id ? 'ia' : 'humano' };
  }

  if (caminho === '/ia-devolver') {   // humano devolve a conversa para a IA
    const u = await usuario(req);
    const id = Number(b.conversationId) || 0;
    const [r] = await sql`select a.nome agente from conversations c join ia_agentes a on (a.canal_id = c.channel_id or a.canal_real_id = c.channel_id) and a.ativo where c.id = ${id}`;
    if (!r) throw new Erro(400, 'esta conversa não tem atendente de IA');
    await sql`insert into ia_conversas (conversation_id, estado, motivo) values (${id}, 'ia', ${'devolvido por ' + u.name})
      on conflict (conversation_id) do update set estado = 'ia', motivo = excluded.motivo, atualizado_em = now()`;
    await sql`update conversations set assignee_id = null, status = 'open' where id = ${id}`;
    await sql`insert into messages (conversation_id, direction, type, body, status) values (${id}, 'note', 'text', ${'🤖 ' + u.name + ' devolveu a conversa para ' + r.agente + ' (IA).'}, 'sent')`;
    await sql`insert into audit_log (user_id, action, entity, entity_id, detail) values (${u.id}, 'ia.devolver', 'conversation', ${id}, ${r.agente})`.catch(() => {});
    return { ok: true };
  }

  if (caminho === '/esqueci') {   // registra o pedido; o administrador vê em Usuários e gera a senha provisória
    const email = String(b.email || '').trim().toLowerCase();
    if (email) await sql`update users set pediu_senha_em = now() where email = ${email} and active = 1`;
    return { ok: true };   // mesma resposta exista ou não o e-mail, para não revelar quem tem conta
  }

  throw new Erro(404, 'rota inexistente');
}

// Mídia das conversas (armazenamento fechado): só abre para quem está logado no ZapDesk.
async function midia(req: Request, caminho: string, cors: Record<string, string>) {
  try { await usuario(req); } catch { return new Response('faça login de novo', { status: 401, headers: cors }); }
  const p = decodeURIComponent(caminho);
  if (!p || p.includes('..')) return new Response(null, { status: 400, headers: cors });
  const K = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, h: Record<string, string> = { apikey: K, Authorization: 'Bearer ' + K };
  const range = req.headers.get('range'); if (range) h.Range = range;   // áudio e vídeo pedem por partes
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/storage/v1/object/authenticated/zapdesk-media/${p.split('/').map(encodeURIComponent).join('/')}`, { headers: h });
  if (!r.ok && r.status !== 206) return new Response(null, { status: 404, headers: cors });
  const out = new Headers(cors);
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { const v = r.headers.get(k); if (v) out.set(k, v); }
  out.set('Cache-Control', 'private, max-age=3600');
  return new Response(r.body, { status: r.status, headers: out });
}

Deno.serve(async (req) => {
  const og = req.headers.get('origin') || '';
  const cors = { 'Access-Control-Allow-Origin': ORIGENS.includes(og) ? og : ORIGENS[0], 'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' };
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const caminho = new URL(req.url).pathname.replace(/^.*\/zapdesk-conta/, '') || '/';
  if (caminho.startsWith('/midia/')) return await midia(req, caminho.slice(7), cors);
  try { return new Response(JSON.stringify(await rota(req, caminho)), { headers: { ...cors, 'Content-Type': 'application/json' } }); }
  catch (e) {
    const st = e instanceof Erro ? e.status : 500;
    if (st === 500) console.error(e);
    return new Response(JSON.stringify({ error: e instanceof Erro ? e.message : 'erro interno' }), { status: st, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
});
