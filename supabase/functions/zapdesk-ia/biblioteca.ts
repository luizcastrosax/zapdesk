// Biblioteca de conhecimento por agente (tela "Atendentes de IA" do painel).
// Regra de ouro: só material APROVADO e DENTRO DA VALIDADE entra nas respostas reais e no simulador.
// Cada salvamento cria uma nova versão do mesmo título; aprovar uma versão arquiva a aprovada anterior.
// Rota: POST /zapdesk-ia/biblioteca  { canal, op, ... }  (canal = canal de treino do agente; só administrador)

// deno-lint-ignore no-explicit-any
type Sql = any;

const norm = (s: string) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const PARADAS = new Set(['que', 'para', 'por', 'uma', 'uns', 'umas', 'dos', 'das', 'com', 'como', 'tem', 'voce', 'voces', 'esta', 'isso', 'qual', 'quais', 'mais', 'muito', 'sobre', 'pela', 'pelo', 'nos', 'nas', 'ele', 'ela', 'meu', 'minha', 'seu', 'sua', 'ser', 'vai', 'sim', 'nao', 'tambem', 'quero', 'gostaria', 'saber']);
const palavras = (s: string) => new Set((norm(s).match(/[a-z0-9]{3,}/g) ?? []).filter(p => !PARADAS.has(p)));
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);   // data de Maceió

// Divide em trechos (parágrafos ou blocos de até ~700 caracteres) e pontua pela sobreposição de palavras com a pergunta.
function trechos(texto: string) {
  const out: string[] = [];
  for (const p of String(texto).split(/\n\s*\n/)) {
    let resto = p.trim();
    while (resto.length > 700) { const corte = resto.lastIndexOf('\n', 700) > 200 ? resto.lastIndexOf('\n', 700) : resto.lastIndexOf('. ', 700) + 1 || 700; out.push(resto.slice(0, corte).trim()); resto = resto.slice(corte).trim(); }
    if (resto) out.push(resto);
  }
  return out;
}
function pontuar(docs: { titulo: string; versao: number; texto: string; prioridade: number }[], pergunta: string, limite = 6) {
  const q = palavras(pergunta);
  if (!q.size) return [];
  const hits: { fonte: string; text: string; nota: number }[] = [];
  for (const d of docs) for (const t of trechos(d.texto)) {
    const w = palavras(d.titulo + ' ' + t);
    const n = [...q].filter(x => w.has(x)).length;
    if (n) hits.push({ fonte: `${d.titulo} · v${d.versao}`, text: t, nota: n / q.size + (d.prioridade ?? 2) * 0.05 });
  }
  return hits.sort((a, b) => b.nota - a.nota).slice(0, limite);
}

async function aprovados(sql: Sql, agente: number) {
  return await sql`select titulo, versao, texto, prioridade from ia_biblioteca
    where agente = ${agente} and estado = 'aprovado' and (validade is null or validade >= ${hoje()}::date) order by prioridade desc, id desc`;
}

// Para o atendimento: trechos aprovados relevantes para a conversa (vazio se não houver material aprovado).
export async function trechosAprovados(sql: Sql, agente: number, pergunta: string) {
  const docs = await aprovados(sql, agente);
  if (!docs.length) return '';
  const hits = pontuar(docs, pergunta, 6);
  // Material de prioridade alta entra sempre (resumido), mesmo sem palavra em comum.
  for (const d of docs) if (d.prioridade >= 3 && !hits.some(h => h.fonte.startsWith(d.titulo + ' ·'))) hits.push({ fonte: `${d.titulo} · v${d.versao}`, text: String(d.texto).slice(0, 700), nota: 0 });
  let total = 0;
  const partes = [];
  for (const h of hits) { if (total + h.text.length > 6000) break; total += h.text.length; partes.push(`[${h.fonte}]\n${h.text}`); }
  return partes.length ? `BIBLIOTECA APROVADA (fonte oficial e atual; vale mais que qualquer outra informação; o que não estiver aqui nem nas regras, diga que vai confirmar)\n${partes.join('\n\n')}` : '';
}

async function extrair(chave: string, mime: string, data: string) {
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent', {
    method: 'POST', headers: { 'x-goog-api-key': chave, 'content-type': 'application/json' }, signal: AbortSignal.timeout(110_000),
    body: JSON.stringify({ contents: [{ role: 'user', parts: [
      { text: 'Extraia todo o conteúdo deste material em português, como texto simples e fiel ao original. Preserve números, datas, valores, tabelas (uma linha por item, colunas separadas por " | ") e a ordem. Não resuma, não comente e não invente. Em áudio ou vídeo, transcreva a fala. Omita dados pessoais (CPF, telefone, e-mail de pessoas).' },
      { inlineData: { mimeType: mime, data } }] }], generationConfig: { temperature: 0, maxOutputTokens: 32000 } }) });
  const o = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Gemini: ' + (o?.error?.message ?? `HTTP ${r.status}`));
  return (o.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('').trim();
}

class Erro extends Error { constructor(public status: number, msg: string) { super(msg); } }

export async function rotaBiblioteca(sql: Sql, b: Record<string, unknown>, userId: number, chave: string) {
  const canal = Number(b.canal) || 0, op = String(b.op || '');
  const [ag] = await sql`select id, canal_id, canal_real_id from ia_agentes where canal_id = ${canal} or id = ${canal} order by (canal_id = ${canal}) desc limit 1`;
  if (!ag) throw new Erro(404, 'agente não encontrado');
  const doc = async (id: unknown) => {
    const [d] = await sql`select id, titulo, texto, versao, estado, validade::text vence, prioridade from ia_biblioteca where id = ${Number(id) || 0} and agente = ${ag.id}`;
    if (!d) throw new Erro(404, 'material não encontrado');
    return d;
  };

  if (op === 'listar') {
    const docs = await sql`select id, titulo, versao, estado, to_char(validade, 'DD/MM/YYYY') validade from ia_biblioteca
      where agente = ${ag.id} and estado <> 'arquivado' or (agente = ${ag.id} and estado = 'arquivado' and criado > now() - interval '60 days')
      order by titulo, versao desc`;
    return { docs };
  }
  if (op === 'abrir') return await doc(b.id);
  if (op === 'extrair') {
    const mime = String(b.mime || ''), data = String(b.data || '');
    if (!/^(application\/pdf|image\/(jpeg|png|webp)|audio\/[\w.+-]+|video\/mp4)$/.test(mime)) throw new Erro(400, 'tipo de arquivo não suportado');
    if (data.length > 21_000_000) throw new Erro(400, 'arquivo acima de 15 MB');
    if (!/^(AIza|AQ\.)/.test(chave)) throw new Erro(500, 'chave do Gemini ausente');
    return { texto: await extrair(chave, mime, data) };
  }
  if (op === 'salvar') {
    const titulo = String(b.titulo || '').trim().slice(0, 120), texto = String(b.texto || '').trim();
    if (!titulo || !texto) throw new Erro(400, 'informe título e conteúdo');
    if (texto.length > 80_000) throw new Erro(400, 'conteúdo acima de 80 mil caracteres');
    const validade = /^\d{4}-\d{2}-\d{2}$/.test(String(b.validade || '')) ? String(b.validade) : null;
    const prioridade = [1, 2, 3].includes(Number(b.prioridade)) ? Number(b.prioridade) : 2;
    const [d] = await sql`insert into ia_biblioteca (agente, titulo, texto, versao, estado, validade, prioridade, autor)
      values (${ag.id}, ${titulo}, ${texto}, (select coalesce(max(versao), 0) + 1 from ia_biblioteca where agente = ${ag.id} and titulo = ${titulo}), 'rascunho', ${validade}, ${prioridade}, ${userId})
      returning id`;
    return { id: d.id };
  }
  if (op === 'aprovar') {
    const d = await doc(b.id);
    if (d.estado !== 'rascunho') throw new Erro(400, 'só rascunho pode ser aprovado');
    if (d.vence && d.vence < hoje()) throw new Erro(400, 'a validade desta versão já passou');
    await sql.begin(async (tx: Sql) => {
      await tx`update ia_biblioteca set estado = 'arquivado' where agente = ${ag.id} and titulo = ${d.titulo} and estado = 'aprovado'`;
      await tx`update ia_biblioteca set estado = 'aprovado' where id = ${d.id}`;
      await tx`insert into audit_log (user_id, action, entity, entity_id, detail) values (${userId}, 'biblioteca.aprovar', 'ia_biblioteca', ${d.id}, ${d.titulo + ' v' + d.versao})`.catch(() => {});
    });
    return { ok: true };
  }
  if (op === 'arquivar') {
    const d = await doc(b.id);
    await sql`update ia_biblioteca set estado = 'arquivado' where id = ${d.id}`;
    return { ok: true };
  }
  if (op === 'testar' || op === 'buscar') {
    const q = String(b.q || '').trim().slice(0, 400);
    if (!q) throw new Erro(400, 'digite uma pergunta');
    const docs = op === 'testar' ? [await doc(b.id)] : await aprovados(sql, ag.id);
    return { hits: pontuar(docs, q, 5).map(({ fonte, text }) => ({ fonte, text })) };
  }
  if (op === 'sugestoes') {   // respostas escritas pela equipe nos canais do agente: candidatas a virar material
    const rows = await sql`select m.body trecho from messages m join conversations c on c.id = m.conversation_id
      where c.channel_id in (${ag.canal_id}, ${ag.canal_real_id ?? 0}) and m.direction = 'out' and m.author_id is not null
        and length(coalesce(m.body, '')) >= 40 and m.created_at > now() - interval '30 days'
      order by m.id desc limit 15`;
    return { rows };
  }
  if (op === 'lacunas') {   // por que a IA passou conversas para a equipe: mostra o que falta na biblioteca
    const rows = await sql`select coalesce(nullif(i.motivo, ''), 'Revisão humana') motivo, count(*)::int n from ia_conversas i join conversations c on c.id = i.conversation_id
      where c.channel_id in (${ag.canal_id}, ${ag.canal_real_id ?? 0}) and i.estado = 'humano' and i.atualizado_em > now() - interval '30 days'
      group by 1 order by 2 desc limit 15`;
    return { rows };
  }
  throw new Erro(400, 'operação desconhecida');
}

export { Erro as ErroBiblioteca };

