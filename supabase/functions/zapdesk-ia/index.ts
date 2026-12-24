// ZapDesk · atendente de IA (Mayara). Chamada pelo banco (gatilho ia_chamar) a cada mensagem de cliente
// em canal com agente ativo. Preço nunca sai da cabeça da IA: ela escreve marcadores e o código preenche pela tabela do Radar.
import postgres from 'npm:postgres@3.4.5';
const num = { to: 20, from: [20, 1700], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) };
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 20, connection: { search_path: 'zapdesk' }, types: { bigint: num } });
const URL_ = Deno.env.get('SUPABASE_URL')!, SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const MODELOS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'];
// Cota ou pico no Google: tenta os modelos em sequência, espera e repete antes de chamar um humano.
const ESPERAS = [0, 12_000, 25_000];
// Tempo humano: entre a mensagem do cliente e a resposta passam de 30 a 40 s (uma pessoa lendo, pensando e digitando).
// Se o cliente mandar outra mensagem nesse intervalo, esta resposta é descartada e a nova chamada responde tudo junto.
const RESPOSTA_MIN = 30_000, RESPOSTA_MAX = 40_000;
const dormir = (ms: number) => new Promise(ok => setTimeout(ok, Math.max(0, ms)));
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const brl = (n: number) => 'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

type Peca = { nome: string; tabela: { de: number; venda: number }[] };
function unitario(p: Peca, q: number) {
  const f = [...p.tabela].sort((a, b) => b.de - a.de).find(t => q >= t.de);
  return f ? Math.round(Number(f.venda) * 100) : null;
}
function preencher(texto: string, pecas: Peca[], ag: any) {
  const erros: string[] = [];
  if (/R\$|\breais\b/i.test(texto)) erros.push('você escreveu valor em dinheiro à mão; use somente os marcadores');
  const out = texto.replace(/\{\{\s*(preco|total|entrada)\s*\|\s*([^|}]+?)\s*\|\s*(\d+)\s*\}\}/g, (_, tipo, nome, qs) => {
    const p = pecas.find(x => x.nome.toLowerCase() === nome.toLowerCase()), q = Number(qs);
    if (!p) { erros.push(`peça inexistente na tabela: ${nome}`); return ''; }
    if (q < ag.minimo || q > ag.max_ia) { erros.push(`quantidade fora do limite para dar preço: ${q}`); return ''; }
    const u = unitario(p, q);
    if (!u) { erros.push(`sem preço para ${nome}`); return ''; }
    return brl((tipo === 'preco' ? u : tipo === 'total' ? u * q : Math.round(u * q / 2)) / 100);
  });
  if (/\{\{|\}\}/.test(out)) erros.push('marcador mal escrito');
  return { out, erros };
}

async function gemini(chave: string, system: string, contents: unknown[]) {
  let ultimo = '';
  for (const espera of ESPERAS) {
  if (espera) await new Promise(ok => setTimeout(ok, espera));
  for (const m of MODELOS) {
    let r: Response;
    try { r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': chave, 'content-type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents,
        generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'low' }, responseMimeType: 'application/json',
          responseSchema: { type: 'OBJECT', required: ['mensagens', 'passar_humano'], properties: {
            mensagens: { type: 'ARRAY', items: { type: 'STRING' }, description: 'UMA única mensagem de WhatsApp, curta, com quebras de linha se precisar' },
            passar_humano: { type: 'BOOLEAN' },
            motivo: { type: 'STRING', description: 'se passar_humano, o motivo em poucas palavras' },
            resumo: { type: 'STRING', description: 'se passar_humano, resumo do pedido para a equipe' } } } } }),
      signal: AbortSignal.timeout(20_000),
    }); } catch (e) { ultimo = (e as Error).message; continue; }
    const o = await r.json().catch(() => ({}));
    if (r.ok) {
      const t = (o.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('');
      const u = o.usageMetadata ?? {};
      return { modelo: m, texto: t, entrada: u.promptTokenCount ?? 0, saida: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
    }
    ultimo = o?.error?.message ?? `HTTP ${r.status}`;
    if (![404, 429, 500, 503].includes(r.status)) throw new Error(ultimo);
  }
  }
  throw new Error(ultimo);
}

async function avisar(convId: number, message: unknown) {
  try {
    const [conv] = await sql`select c.*, ct.name contact_name, ct.wa_id, ch.name channel_name, ch.display_phone, u.name assignee_name, d.name department_name,
      d.color department_color, '[]'::json tags, true window_open from conversations c join contacts ct on ct.id = c.contact_id join channels ch on ch.id = c.channel_id
      left join users u on u.id = c.assignee_id left join departments d on d.id = c.department_id where c.id = ${convId}`;
    const [{ value }] = await sql`select value from settings where key = 'jwt_secret'`;
    const enc = new TextEncoder();
    const k = await crypto.subtle.importKey('raw', enc.encode(value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const salas = ['managers', ...(conv.department_id ? [`dep:${conv.department_id}`] : []), ...(conv.assignee_id ? [`user:${conv.assignee_id}`] : [])];
    const _eid = crypto.randomUUID();
    const messages = await Promise.all(salas.map(async s => {
      const h = [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('rt:' + s)))].map(b => b.toString(16).padStart(2, '0')).join('');
      return { topic: 'zd-' + h.slice(0, 32), event: 'message:new', payload: { conversation: conv, message, _eid } };
    }));
    await fetch(`${URL_}/realtime/v1/api/broadcast`, { method: 'POST', headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }) });
  } catch (e) { console.error('[aviso]', e); }
}
async function gravar(convId: number, direction: 'out' | 'note' | 'system', body: string) {
  const [m] = await sql`insert into messages (conversation_id, direction, type, body, wa_message_id, status)
    values (${convId}, ${direction}, 'text', ${body}, ${direction === 'out' ? 'ia.' + crypto.randomUUID() : null}, ${direction === 'out' ? 'delivered' : 'sent'}) returning *`;
  if (direction === 'out') await sql`update conversations set last_message_at = now(), last_message_preview = ${body.slice(0, 120)}, first_response_at = coalesce(first_response_at, now()) where id = ${convId}`;
  await avisar(convId, m);
}
async function passar(convId: number, motivo: string, resumo: string) {
  await sql`insert into ia_conversas (conversation_id, estado, motivo) values (${convId}, 'humano', ${motivo})
    on conflict (conversation_id) do update set estado = 'humano', motivo = excluded.motivo, atualizado_em = now()`;
  await sql`update conversations set status = 'queued', priority = 'high' where id = ${convId} and assignee_id is null`;
  await gravar(convId, 'note', `🤝 Mayara passou para a equipe.\nMotivo: ${motivo}\n${resumo}`.trim());
}

async function responder(msgId: number) {
  const inicio = Date.now(), alvo = RESPOSTA_MIN + Math.random() * (RESPOSTA_MAX - RESPOSTA_MIN);
  const [x] = await sql`select m.id, m.type, c.id conv, c.assignee_id, c.channel_id, ct.name cliente, ch.access_token, a.*, a.id agente_id, coalesce(i.estado, 'ia') estado
    from messages m join conversations c on c.id = m.conversation_id join contacts ct on ct.id = c.contact_id join channels ch on ch.id = c.channel_id
    join ia_agentes a on a.canal_id = c.channel_id and a.ativo left join ia_conversas i on i.conversation_id = c.id where m.id = ${msgId}`;
  if (!x) return 'sem agente';
  const conv = x.conv;
  if (x.apenas_treino && x.access_token) return 'canal real bloqueado no modo treino';
  if (x.estado !== 'ia' || x.assignee_id) return 'com humano';
  const hist = (await sql`select id, direction, type, body, author_id from messages where conversation_id = ${conv} and direction in ('in','out') order by id desc limit 40`).reverse();
  if (hist.some((m: any) => m.direction === 'out' && m.author_id)) return 'com humano';
  if (x.type !== 'text') { await dormir(alvo - (Date.now() - inicio)); await gravar(conv, 'out', 'Recebi seu arquivo! Vou chamar alguém da equipe para ver com você, tá?'); await passar(conv, 'cliente enviou arquivo', ''); return 'arquivo'; }

  const pecas = (await sql`select nome, tabela from public.hz_pecas where jsonb_typeof(tabela::jsonb) = 'array' order by nome`) as unknown as Peca[];
  const marcos = [x.minimo, 30, 50, 100, 300].filter((v: number, i: number, a: number[]) => v <= x.max_ia && a.indexOf(v) === i);
  const tabela = pecas.map(p => `- ${p.nome}: ` + marcos.map((q: number) => `${q}+ = ${brl((unitario(p, q) ?? 0) / 100)}`).join('; ')).join('\n');
  const system = `${x.instrucoes}

${x.conhecimento}

PEDIDO MÍNIMO: ${x.minimo} peças por modelo. Abaixo disso, explique com gentileza que o mínimo é ${x.minimo} e convide a completar. Não ofereça exceção.
PEDIDOS ACIMA DE ${x.max_ia} PEÇAS: não dê preço; diga que pedido desse porte recebe atendimento especial e passe para um humano.

TABELA DE PREÇO POR PEÇA (só para você consultar e comparar)
${tabela}

COMO ESCREVER PREÇO (obrigatório)
Nunca escreva valores em dinheiro à mão, nem "R$", nem "reais". Escreva marcadores com o nome exato da peça na tabela e a quantidade; o sistema troca pelo valor certo:
{{preco|NOME|QUANTIDADE}} = preço por peça; {{total|NOME|QUANTIDADE}} = total do pedido; {{entrada|NOME|QUANTIDADE}} = metade do total.
Exemplo: "Para 50 peças, a Algodão + DTF sai a {{preco|Algodão + DTF|50}} cada."
Só cite preço de quantidade entre ${x.minimo} e ${x.max_ia}. "+ DTF" sem complemento é estampa em um lado só; "frente e costas" são os dois lados.

PASSE PARA UM HUMANO (passar_humano = true) quando o cliente: quiser fechar ou pagar; pedir desconto; tiver urgência menor que o prazo; reclamar ou estiver irritado; pedir para falar com uma pessoa; pedir mais de ${x.max_ia} peças; quiser visitar ou o endereço exato; perguntar algo que você não sabe; pedir produto sem tabela, depois que você tiver a quantidade.
Ao passar, avise o cliente em uma frase (fale "nossa equipe", nunca "um humano"), sem prometer horário, e preencha motivo e resumo (uso, peça, quantidade, data, arte, preço já informado).

${hist.some((m: any) => m.direction === 'out') ? 'Você já cumprimentou nesta conversa: não cumprimente nem se apresente de novo.' : `ESTA É A SUA PRIMEIRA RESPOSTA: cumprimente de forma leve e natural e diga só o seu primeiro nome junto com a loja (ex.: "Oii, boa tarde! Aqui é a ${x.nome}, da Horizontal 😊"), já emendando no que o cliente disse. Não diga "assistente virtual" nem descreva o que você é.`}
Cliente: ${x.cliente || 'nome não informado'}. Hoje: ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Maceio', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}, ${new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', minute: '2-digit' })} (horário de Maceió).`;

  const contents: any[] = [];
  for (const m of hist as any[]) {
    const role = m.direction === 'in' ? 'user' : 'model', t = m.body || '(vazio)';
    const u = contents.at(-1);
    if (u?.role === role) u.parts[0].text += '\n' + t; else contents.push({ role, parts: [{ text: t }] });
  }
  if (contents[0]?.role === 'model') contents.shift();
  const [cofre] = await sql`select valor from public.config_privada where chave = 'ia_api_key'`;
  let entrada = 0, saida = 0, modelo = '', tent = 0, erro = '';
  try {
    if (!/^(AIza|AQ\.)/.test(cofre?.valor ?? '')) throw new Error('chave do Gemini ausente');
    while (tent < 3) {
      tent++;
      const r = await gemini(cofre.valor, system, contents);
      entrada += r.entrada; saida += r.saida; modelo = r.modelo;
      let o: any; try { o = JSON.parse(r.texto); } catch { erro = 'resposta fora do formato'; continue; }
      const feitas = (o.mensagens ?? []).map((t: string) => preencher(String(t).trim(), pecas, x)).filter((p: any) => p.out || p.erros.length).slice(0, 3);
      const erros = feitas.flatMap((p: any) => p.erros);
      if (!feitas.length) erros.push('nenhuma mensagem');
      if (erros.length) {
        erro = erros.join('; ');
        contents.push({ role: 'model', parts: [{ text: r.texto || '{}' }] }, { role: 'user', parts: [{ text: `[SISTEMA, não é o cliente] Resposta recusada: ${erro}. Reescreva a resposta ao cliente corrigindo isso.` }] });
        continue;
      }
      // Se o cliente escreveu de novo ou um humano entrou enquanto a IA pensava, esta resposta é descartada.
      const [s] = await sql`select (select max(id) from messages where conversation_id = ${conv} and direction = 'in') ult, assignee_id from conversations where id = ${conv}`;
      if (s.ult !== msgId || s.assignee_id) { erro = 'descartada'; return 'descartada'; }
      erro = '';
      await sql`insert into ia_conversas (conversation_id) values (${conv}) on conflict do nothing`;
      // Uma mensagem só por resposta: a Meta conta cada mensagem na cota grátis mensal.
      let final = feitas.map((f: any) => f.out).join('\n\n');
      // Espera o tempo humano antes de enviar; se o cliente escreveu de novo ou a equipe assumiu, descarta.
      await dormir(alvo - (Date.now() - inicio));
      const [s2] = await sql`select (select max(id) from messages where conversation_id = ${conv} and direction = 'in') ult, assignee_id from conversations where id = ${conv}`;
      if (s2.ult !== msgId || s2.assignee_id) { erro = 'descartada'; return 'descartada'; }
      await gravar(conv, 'out', final);
      if (o.passar_humano) await passar(conv, o.motivo || 'não informado', o.resumo || '');
      return 'ok';
    }
    throw new Error(erro);
  } catch (e) {
    erro = String((e as Error).message ?? e).slice(0, 300);
    await dormir(alvo - (Date.now() - inicio));
    await gravar(conv, 'out', 'Vou chamar alguém da nossa equipe para continuar com você, tá?');
    await passar(conv, 'falha da IA', erro);
    return 'falha: ' + erro;
  } finally {
    await sql`insert into ia_uso (conversation_id, modelo, tokens_entrada, tokens_saida, tentativas, erro) values (${conv}, ${modelo}, ${entrada}, ${saida}, ${tent}, ${erro || null})`;
  }
}

Deno.serve(async (req) => {
  const [s] = await sql`select value from settings where key = 'ia_secret'`;
  if (!s?.value || req.headers.get('x-ia-segredo') !== s.value) return json({ ok: false }, 401);
  const { id } = await req.json().catch(() => ({}));
  if (!Number.isInteger(id)) return json({ ok: false }, 400);
  const tarefa = responder(id).then(r => console.log('[ia]', id, r)).catch(e => console.error('[ia]', id, e));
  // @ts-ignore EdgeRuntime existe no Supabase Edge Runtime
  if (typeof EdgeRuntime !== 'undefined') { EdgeRuntime.waitUntil(tarefa); return json({ ok: true, r: 'agendada' }); }
  await tarefa; return json({ ok: true });
});
