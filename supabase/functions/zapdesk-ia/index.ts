// ZapDesk · atendentes de IA (Mayara, Rafaela...: uma linha em ia_agentes por atendente). Chamada pelo banco (gatilho ia_chamar) a cada mensagem de cliente
// em canal com agente ativo. Preço nunca sai da cabeça da IA: ela escreve marcadores e o código preenche pela tabela do Radar.
import postgres from 'npm:postgres@3.4.5';
import { jwtVerify } from 'npm:jose@5.9.6';
import { rotaBiblioteca, trechosAprovados, ErroBiblioteca } from './biblioteca.ts';
import * as Cad from './cadastro.ts';
import * as Cont from './continuidade.ts';
import * as Con from './conhecido.ts';
import { Mp3Encoder } from 'npm:@breezystack/lamejs@1.2.7';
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
// Artigo do nome da atendente: Mayara -> 'a', Luiz Castro -> 'o' (primeiro nome terminado em 'a' é tratado como feminino).
const artigo = (nome: string) => /a$/i.test(String(nome).trim().split(/\s+/)[0]) ? 'a' : 'o';
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const brl = (n: number) => 'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

type Peca = { nome: string; tabela: { de: number; venda: number }[] };
function unitario(p: Peca, q: number) {
  const f = [...p.tabela].sort((a, b) => b.de - a.de).find(t => q >= t.de);
  return f ? Math.round(Number(f.venda) * 100) : null;
}
function preencher(texto: string, pecas: Peca[], ag: any, falaCliente = '') {
  const erros: string[] = [], precos: Record<string, Record<string, string>> = {};
  if (ag.dados === 'precos_horizontal') {
    if (/R\$|\breais\b/i.test(texto)) erros.push('você escreveu valor em dinheiro à mão; use somente os marcadores');
  } else {   // sem tabela: só pode citar valor que o cliente disse ou que está no conhecimento oficial do agente; nunca percentual
    if (/\d\s*%|por cento/i.test(texto)) erros.push('não cite percentual');
    const fonte = falaCliente + ' ' + (ag.conhecimento ?? '');
    const ditos = new Set((fonte.match(/\d[\d.,]*/g) ?? []).map(n => n.replace(/[.,]+$/, '').replace(/[.,]\d{2}$/, '').replace(/\D/g, '')));
    for (const m of texto.matchAll(/R\$\s*(\d[\d.,]*)|(\d[\d.,]*)\s*reais/gi)) if (!ditos.has((m[1] ?? m[2]).replace(/[.,]+$/, '').replace(/[.,]\d{2}$/, '').replace(/\D/g, ''))) erros.push('você citou um valor que o cliente não disse');
  }
  const out = texto.replace(/\{\{\s*(preco|total|entrada)\s*\|\s*([^|}]+?)\s*\|\s*(\d+)\s*\}\}/g, (_, tipo, nome, qs) => {
    const p = pecas.find(x => x.nome.toLowerCase() === nome.toLowerCase()), q = Number(qs);
    if (!p) { erros.push(`peça inexistente na tabela: ${nome}`); return ''; }
    if (q < ag.minimo || q > ag.max_ia) { erros.push(`quantidade fora do limite para dar preço: ${q}`); return ''; }
    const u = unitario(p, q);
    if (!u) { erros.push(`sem preço para ${nome}`); return ''; }
    const v = brl((tipo === 'preco' ? u : tipo === 'total' ? u * q : Math.round(u * q / 2)) / 100);
    (precos[`${p.nome} · ${q} peças`] ??= {})[tipo] = v;
    return v;
  });
  // Serviços com preço fixo (ex.: private label), da tabela zapdesk.ia_servicos: {{servico|NOME|QUANTIDADE}} = valor x quantidade.
  const out2 = out.replace(/\{\{\s*servico\s*\|\s*([^|}]+?)\s*\|\s*(\d+)\s*\}\}/g, (_, nome, qs) => {
    const s = (ag.servicos ?? []).find((x: any) => x.nome.toLowerCase() === nome.toLowerCase()), q = Number(qs);
    if (!s) { erros.push(`serviço inexistente na tabela: ${nome}`); return ''; }
    if (q < 1 || q > 50) { erros.push(`quantidade fora do limite para serviço: ${q}`); return ''; }
    const v = brl(Number(s.valor) * q);
    const un = s.unidade.replace(/^por /, '');
    (precos[`${s.nome} · ${q} ${q > 1 ? ({ 'coleção': 'coleções' } as Record<string, string>)[un] ?? un + 's' : un}`] ??= {}).total = v;
    return v;
  });
  // Abatimento: {{abatido|NOME|QUANTIDADE|PRODUCAO}} só vale se o serviço tiver abatimento e a produção total passar do mínimo.
  const out3 = out2.replace(/\{\{\s*abatido\s*\|\s*([^|}]+?)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\}\}/g, (_, nome, qs, ps) => {
    const s = (ag.servicos ?? []).find((x: any) => x.nome.toLowerCase() === nome.toLowerCase()), q = Number(qs), prod = Number(ps);
    if (!s) { erros.push(`serviço inexistente na tabela: ${nome}`); return ''; }
    if (!s.abatimento_pct || !s.abate_acima) { erros.push(`este serviço não tem abatimento: ${nome}`); return ''; }
    if (prod <= Number(s.abate_acima)) { erros.push(`abatimento só para produção acima de ${s.abate_acima} peças; o cliente falou em ${prod}`); return ''; }
    if (q < 1 || q > 50) { erros.push(`quantidade fora do limite para serviço: ${q}`); return ''; }
    const v = brl(Math.round(Number(s.valor) * q * (100 - Number(s.abatimento_pct))) / 100);
    (precos[`${s.nome} com abatimento · produção de ${prod} peças`] ??= {}).total = v;
    return v;
  });
  if (/\{\{|\}\}/.test(out3)) erros.push('marcador mal escrito');
  return { out: out3, erros, precos };
}
const NOME_PRECO: Record<string, string> = { preco: 'por peça', total: 'total', entrada: 'entrada' };
const anotar = (l: Record<string, Record<string, string>>[]) => l.flatMap(p => Object.entries(p)).map(([k, v]) =>
  `${k}\n` + ['preco', 'total', 'entrada'].filter(t => v[t]).map(t => `${v[t]} ${NOME_PRECO[t]}`).join(' · ')).join('\n');

// ---------- Áudio ----------
const MODELOS_VOZ = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];
const b64 = (b: Uint8Array) => { let t = ''; for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(t); };
const deB64 = (t: string) => Uint8Array.from(atob(t), c => c.charCodeAt(0));
async function guardar(dados: Uint8Array, mime: string, ext: string) {
  const caminho = `audios/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
  const r = await fetch(`${URL_}/storage/v1/object/zapdesk-media/${caminho}`, { method: 'POST', headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, 'Content-Type': mime }, body: dados });
  if (!r.ok) throw new Error('falha ao salvar o áudio');
  return `${URL_}/storage/v1/object/public/zapdesk-media/${caminho}`;
}
async function baixar(url: string, token: string | null) {
  const pub = `${URL_}/storage/v1/object/public/zapdesk-media/`;   // armazenamento fechado: lê com a chave de serviço
  if (url.startsWith(pub)) return new Uint8Array(await (await fetch(`${URL_}/storage/v1/object/authenticated/zapdesk-media/${url.slice(pub.length)}`, { headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE } })).arrayBuffer());
  const id = url.match(/^\/api\/media\/\d+\/(\d+)$/)?.[1];
  if (!id || !token) throw new Error('áudio indisponível');
  const h = { Authorization: 'Bearer ' + token };
  const meta = await (await fetch(`https://graph.facebook.com/v21.0/${id}`, { headers: h })).json();
  return new Uint8Array(await (await fetch(meta.url, { headers: h })).arrayBuffer());
}
async function transcrever(chave: string, audio: Uint8Array, mime: string) {
  const r = await chamar(chave, MODELOS, [0, 8000], { contents: [{ role: 'user', parts: [
    { text: 'Transcreva este áudio de um cliente no WhatsApp de uma empresa, em português do Brasil, exatamente como foi falado. Corrija só a pontuação e escreva quantidades em algarismos ("cem camisas" vira "100 camisas", nunca "sem camisas"). Não resuma, não comente, não responda ao que ele diz e não invente nada. Se não houver fala, escreva apenas: (sem fala)' },
    { inlineData: { mimeType: mime.split(';')[0], data: b64(audio) } }] }], generationConfig: { temperature: 0, maxOutputTokens: 4096 } });
  return r.texto.trim();
}
async function falar(chave: string, texto: string, nomeVoz: string) {
  const limpo = texto.replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').replace(/@horizontalmodapraia/g, 'arroba horizontal moda praia').replace(/\+ DTF/g, 'com estampa DTF').trim();
  let ultimo = '';
  for (const m of MODELOS_VOZ) {   // cada modelo tem cota grátis própria; acabou uma, usa a próxima
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': chave, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: `Fale em português do Brasil, com sotaque nordestino leve, como uma vendedora simpática gravando um áudio de WhatsApp: calorosa, natural, em ritmo de conversa, sem tom de locutora. Leia somente este texto:\n${limpo}` }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: nomeVoz } } } } }), signal: AbortSignal.timeout(40_000) });
      const o = await r.json().catch(() => ({}));
      const d = o.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
      if (!r.ok || !d) { ultimo = o?.error?.message ?? 'sem áudio'; continue; }
      const taxa = Number(d.mimeType?.match(/rate=(\d+)/)?.[1] ?? 24000), bytes = deB64(d.data);
      if (!/L16|pcm/i.test(d.mimeType ?? '')) { ultimo = 'formato ' + d.mimeType; continue; }
      const pcm = new Int16Array(bytes.buffer, 0, bytes.length >> 1), enc = new Mp3Encoder(1, taxa, 48), partes: Uint8Array[] = [];
      for (let i = 0; i < pcm.length; i += 1152) { const x = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (x.length) partes.push(new Uint8Array(x)); }
      const f = enc.flush(); if (f.length) partes.push(new Uint8Array(f));
      return { url: await guardar(new Uint8Array(await new Blob(partes as BlobPart[]).arrayBuffer()), 'audio/mpeg', 'mp3'), modelo: m };
    } catch (e) { ultimo = (e as Error).message; }
  }
  console.error('[voz]', ultimo);
  return { url: null, modelo: '', erro: ultimo };
}

async function chamar(chave: string, modelos: string[], esperas: number[], corpo: unknown) {
  let ultimo = '';
  for (const espera of esperas) {
    if (espera) await new Promise(ok => setTimeout(ok, espera));
    for (const m of modelos) {
      let r: Response;
      try { r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': chave, 'content-type': 'application/json' }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(20_000) });
      } catch (e) { ultimo = (e as Error).message; continue; }
      const o = await r.json().catch(() => ({}));
      if (r.ok) {
        const u = o.usageMetadata ?? {};
        return { modelo: m, texto: (o.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join(''),
          entrada: u.promptTokenCount ?? 0, saida: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
      }
      ultimo = o?.error?.message ?? `HTTP ${r.status}`;
      if (![404, 429, 500, 503].includes(r.status)) throw new Error(ultimo);
    }
  }
  throw new Error(ultimo);
}
const gemini = (chave: string, system: string, contents: unknown[], etapas?: string[]) => chamar(chave, MODELOS, ESPERAS, { systemInstruction: { parts: [{ text: system }] }, contents,
  generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'low' }, responseMimeType: 'application/json',
    responseSchema: { type: 'OBJECT', required: [...(etapas ? ['lic_etapa'] : []), 'mensagens', 'formato', 'passar_humano'], properties: {
      ...(etapas ? { lic_etapa: { type: 'STRING', enum: etapas, description: 'etapa do SCRIPT DE LICENCIADO que vai agora, ou nenhuma' } } : {}),
      mensagens: { type: 'ARRAY', items: { type: 'STRING' }, description: 'UMA única mensagem de WhatsApp, curta, com quebras de linha se precisar' },
      formato: { type: 'STRING', enum: ['texto', 'audio'], description: 'como a resposta vai para o cliente' },
      passar_humano: { type: 'BOOLEAN' },
      motivo: { type: 'STRING', description: 'se passar_humano, o motivo em poucas palavras' },
      resumo: { type: 'STRING', description: 'se passar_humano, resumo do pedido para a equipe' } } } } });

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
async function gravar(convId: number, direction: 'out' | 'note' | 'system', body: string, audio: string | null = null, nome = 'IA') {
  const [m] = await sql`insert into messages (conversation_id, direction, type, media_url, media_mime, body, wa_message_id, status)
    values (${convId}, ${direction}, ${audio ? 'audio' : 'text'}, ${audio}, ${audio ? 'audio/mpeg' : null}, ${body}, ${direction === 'out' ? `ia.${nome}.${crypto.randomUUID()}` : null}, ${direction === 'out' ? 'delivered' : 'sent'}) returning *`;
  if (direction === 'out') await sql`update conversations set last_message_at = now(), last_message_preview = ${body.slice(0, 120)}, first_response_at = coalesce(first_response_at, now()) where id = ${convId}`;
  await avisar(convId, m);
}
async function passar(convId: number, motivo: string, resumo: string, nome: string, paraAdmin = false) {
  await sql`insert into ia_conversas (conversation_id, estado, motivo) values (${convId}, 'humano', ${motivo})
    on conflict (conversation_id) do update set estado = 'humano', motivo = excluded.motivo, atualizado_em = now()`;
  // Vai direto para um vendedor (online, do setor, menos ocupado); sem vendedor cadastrado, para o administrador.
  const [esc] = paraAdmin ? await sql`select id as uid from users where role = 'admin' and active = 1 order by id limit 1` : await sql`select zapdesk.ia_escolher_humano(${convId}) as uid`;
  const [dest] = esc?.uid ? await sql`update conversations set assignee_id = ${esc.uid}, status = 'open', priority = 'high'
    where id = ${convId} and assignee_id is null returning (select name from users where id = ${esc.uid}) as nome` : [];
  if (!dest) await sql`update conversations set status = 'queued', priority = 'high' where id = ${convId} and assignee_id is null`;
  if (dest) {
    await sql`insert into audit_log (user_id, action, entity, entity_id, detail) values (null, 'ia.transferir', 'conversation', ${convId}, ${JSON.stringify({ para: esc.uid, motivo })})`;
    // O aviso no celular do vendedor sai pelo gatilho zapdesk.aviso_atribuicao (vale para IA e transferência).
  }
  await gravar(convId, 'note', `🤝 ${nome} passou para ${dest ? dest.nome : 'a equipe'}.\nMotivo: ${motivo}\n${resumo}`.trim());
}

async function responder(msgId: number) {
  const inicio = Date.now(), alvo = RESPOSTA_MIN + Math.random() * (RESPOSTA_MAX - RESPOSTA_MIN);
  const esperar = () => dormir(alvo - (Date.now() - inicio));
  const [x] = await sql`select m.type, m.body, m.media_url, m.media_mime, c.id conv, c.assignee_id, c.channel_id, ct.name cliente, ch.access_token, a.*, a.id agente_id, coalesce(i.estado, 'ia') estado
    from messages m join conversations c on c.id = m.conversation_id join contacts ct on ct.id = c.contact_id join channels ch on ch.id = c.channel_id
    join ia_agentes a on (a.canal_id = c.channel_id or a.canal_real_id = c.channel_id) and a.ativo left join ia_conversas i on i.conversation_id = c.id where m.id = ${msgId}`;
  if (!x) return 'sem agente';
  const conv = x.conv;
  if (x.apenas_treino && x.access_token) return 'canal real bloqueado no modo treino';
  const [cofre] = await sql`select valor from public.config_privada where chave = 'ia_api_key'`;
  // Todo áudio do cliente vira texto e fica salvo, mesmo quando um humano já assumiu a conversa.
  if (x.type === 'audio' && x.media_url && !x.body) {
    let fala = '';
    try { fala = await transcrever(cofre?.valor ?? '', await baixar(x.media_url, x.access_token), x.media_mime || 'audio/ogg'); } catch (e) { console.error('[transcrição]', e); }
    const [m] = await sql`update messages set body = ${fala || '(não foi possível transcrever este áudio)'} where id = ${msgId} returning *`;
    await sql`update conversations set last_message_preview = ${('🎤 ' + m.body).slice(0, 120)} where id = ${conv}`;
    await avisar(conv, m);
    x.semFala = !fala || /^\(sem fala\)/i.test(fala);
  }
  const fluxo = await Cad.ligado(sql, x);
  const lic = await Cad.licLigado(sql, x);
  if (fluxo) await Cad.registrar(sql, x, conv, msgId, URL_, SERVICE);
  if (x.estado !== 'ia' || x.assignee_id) return 'com humano';
  const hist = await Cont.historico(sql, conv) as any[];
  if (x.semFala) { await esperar(); await gravar(conv, 'out', `${hist.some((m: any) => m.direction === 'out') ? '' : `Oii! Aqui é ${artigo(x.nome)} ${x.nome}, da ${x.marca || x.empresa}. `}Não consegui ouvir seu áudio direito. Pode mandar de novo ou escrever pra mim?`, null, x.nome); return 'áudio sem fala'; }
  let momento: string | undefined, cadId = 0;
  if (fluxo) {
    const a = await Cad.avancar(sql, x, conv, hist as any[], {
      // foto: tempo humano inteiro; texto: só o bastante para a foto enviada junto ser registrada (a IA ainda espera depois)
      esperar: () => ['text', 'audio'].includes(x.type) ? dormir(6_000) : esperar(),
      vale: async () => { const [s] = await sql`select (select max(id) from messages where conversation_id = ${conv} and direction = 'in') ult, assignee_id from conversations where id = ${conv}`; return s.ult === msgId && !s.assignee_id; },
      enviar: async t => { await esperar(); await gravar(conv, 'out', t, null, x.nome); },
      passar: (m, r) => passar(conv, m, r, x.nome, true),
      // Ficha digitada na nota interna: a leitura fica na zapdesk-cadastro, que recusa cliente real sem a cota paga.
      transcrever: async id => {
        const [s] = await sql`select value from settings where key = 'ia_secret'`;
        const r = await fetch(`${URL_}/functions/v1/zapdesk-cadastro/transcrever`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ia-segredo': s.value }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(75_000) }).then(r => r.json()).catch(() => null);
        if (r?.nota) await gravar(conv, 'note', r.nota);
      } });
    if (a && 'fim' in a) return 'cadastro: ' + a.fim;
    if (a) { momento = a.regra; cadId = a.cad?.id ?? 0; }
    x.instrucoes = x.instrucoes.replace('Não peça CPF nem documento: o consultor cuida do cadastro.', 'Sobre CPF e documento, siga o FLUXO DE CADASTRO.');
    x.passar_quando = x.passar_quando.replace('disser que quer fazer o cadastro ou a análise e já informou o valor da conta; mandar a conta de luz; ', '');
  }
  if (x.type !== 'text' && x.type !== 'audio') { await esperar(); await gravar(conv, 'out', 'Recebi seu arquivo! Vou chamar alguém da equipe para ver com você, tá?', null, x.nome); await passar(conv, 'cliente enviou arquivo (foto ou documento)', '', x.nome); return 'arquivo'; }

  if (x.dados === 'campanhas_igreen') await dormir(5_000 - (Date.now() - inicio));   // a origem do anúncio é gravada uns 2 s depois da mensagem
  const sabe = await Con.buscar(sql, x, conv, hist, Cad.mascarar);
  const precos = x.dados === 'precos_horizontal';
  const pecas = (precos ? await sql`select nome, tabela from public.hz_pecas where jsonb_typeof(tabela::jsonb) = 'array' order by nome` : []) as unknown as Peca[];
  const marcos = [x.minimo, 30, 50, 100, 300].filter((v: number, i: number, a: number[]) => v <= x.max_ia && a.indexOf(v) === i);
  const tabela = pecas.map(p => `- ${p.nome}: ` + marcos.map((q: number) => `${q}+ = ${brl((unitario(p, q) ?? 0) / 100)}`).join('; ')).join('\n');
  x.servicos = await sql`select nome, valor, unidade, descricao, abatimento_pct, abate_acima from ia_servicos where agente_id = ${x.agente_id} and ativo order by id`;
  let regras = '';
  if (precos) regras = `PEDIDO MÍNIMO: ${x.minimo} peças por modelo. Abaixo disso, explique com gentileza que o mínimo é ${x.minimo} e convide a completar. Não ofereça exceção.
PEDIDOS ACIMA DE ${x.max_ia} PEÇAS: não dê preço; diga que pedido desse porte recebe atendimento especial e passe para um humano.

TABELA DE PREÇO POR PEÇA (só para você consultar e comparar)
${tabela}

COMO ESCREVER PREÇO (obrigatório)
Nunca escreva valores em dinheiro à mão, nem "R$", nem "reais". Escreva marcadores com o nome exato da peça na tabela e a quantidade; o sistema troca pelo valor certo:
{{preco|NOME|QUANTIDADE}} = preço por peça; {{total|NOME|QUANTIDADE}} = total do pedido; {{entrada|NOME|QUANTIDADE}} = metade do total.
Exemplo: "Para 50 peças, a Algodão + DTF sai a {{preco|Algodão + DTF|50}} cada."
Só cite preço de quantidade entre ${x.minimo} e ${x.max_ia}. "+ DTF" sem complemento é estampa em um lado só; "frente e costas" são os dois lados.`;
  if (x.servicos.length) regras += `

SERVIÇOS COM PREÇO FIXO (só para você consultar)
${x.servicos.map((s: any) => `- ${s.nome}: ${brl(Number(s.valor))} ${s.unidade}. ${s.descricao}${s.abatimento_pct ? ` Tem abatimento de ${Number(s.abatimento_pct)}% se o cliente fechar produção acima de ${s.abate_acima} peças no total.` : ''}`).join('\n')}
Para citar valor de serviço, use o marcador {{servico|NOME EXATO|QUANTIDADE}}; o sistema troca pelo valor certo (valor x quantidade). Nunca escreva o valor à mão.
Exemplo: "O Essencial para 3 modelos fica {{servico|Private label Essencial|3}}."
Valor com abatimento: {{abatido|NOME EXATO|QUANTIDADE|PRODUÇÃO TOTAL EM PEÇAS}}. Só use quando o próprio cliente disser a quantidade total que vai produzir e ela passar do mínimo do abatimento; o sistema confere.
Exemplo: "Fechando a produção de 300 peças, o Essencial dos 3 modelos cai para {{abatido|Private label Essencial|3|300}}."`;
  if (x.dados === 'campanhas_igreen') {
    const c = await sql`select nome, titulo, subtitulo, evento_data::text, evento_inicio::text, evento_local, regiao from public.campanhas where ativa order by ordem`;
    regras = 'CAMPANHAS NO AR (única fonte de data, horário e local; o que faltar aqui, diga que ainda será confirmado)\n' + c.map((k: any) =>
      `- ${k.nome}: ${[k.titulo, k.subtitulo, k.evento_data && 'data ' + k.evento_data.split('-').reverse().join('/'), k.evento_inicio && 'início ' + k.evento_inicio, k.produto === 'summit' || k.evento_data ? 'local ' + (k.evento_local || 'a confirmar') : '', k.regiao].filter(Boolean).join(' | ')}`).join('\n')
      + '\n\nVALORES: não escreva percentual nenhum e só repita valor em dinheiro que o próprio cliente disse.\nDISTRIBUIDORA: não diga o nome dela se a pessoa não informou; fale "a sua distribuidora".';
  }
  if (fluxo) regras += '\n\n' + Cad.regras(momento);
  if (lic) { Cad.ajustarLic(x); regras += '\n\n' + Cad.regrasLic(); }
  // Biblioteca: só material aprovado e dentro da validade, escolhido pelo que o cliente falou por último.
  const biblio = await trechosAprovados(sql, x.agente_id, hist.filter((m: any) => m.direction === 'in').slice(-3).map((m: any) => m.body ?? '').join(' ')).catch(() => '');
  const system = `${x.instrucoes}

${Cont.regras(hist, lic)}

${sabe.texto}

${x.conhecimento}

${regras}
${biblio ? '\n' + biblio + '\n' : ''}
TEXTO OU ÁUDIO
Mensagens marcadas com [mandou áudio] foram faladas pelo cliente; você entende o que ele disse. Nunca escreva essa marca.
A última mensagem do cliente veio em ${x.type === 'audio' ? 'ÁUDIO: use formato = audio, a não ser que ele peça por escrito ou diga que não pode ouvir' : 'TEXTO: use formato = texto, a não ser que ele peça que você mande áudio'}.
Quando o formato for audio, escreva como se fala: frases curtas e naturais, sem lista, sem símbolos, no máximo umas 50 palavras.

PASSE PARA UM HUMANO (passar_humano = true) quando a pessoa: ${x.passar_quando}
Ao passar, avise o cliente em uma frase (fale "nossa equipe", nunca "um humano"), sem prometer horário, e preencha motivo e resumo.

${hist.some((m: any) => m.direction === 'out') ? 'Você já cumprimentou nesta conversa: não cumprimente nem se apresente de novo.' : (x.abertura
    ? `ESTA É A SUA PRIMEIRA RESPOSTA: abra exatamente neste modelo, com a saudação certa para a hora: "${x.abertura}" Depois siga com a mensagem, já emendando no que o cliente disse. Não diga "assistente virtual" nem descreva o que você é.`
    : `ESTA É A SUA PRIMEIRA RESPOSTA: cumprimente de forma leve, de acordo com a hora, e diga só o seu primeiro nome junto com a loja (ex.: "Oii, boa noite! Aqui é ${artigo(x.nome)} ${x.nome}, da ${x.marca || x.empresa}."), já emendando no que o cliente disse. Não diga "assistente virtual" nem descreva o que você é.`)}
Cliente: ${x.cliente || 'nome não informado'}. Hoje: ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Maceio', weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}, ${new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', minute: '2-digit' })} (horário de Maceió).`;

  // Voltou só com um "oi" no meio do caminho: retoma a última pendência, sem passar pela IA.
  const volta = fluxo && lic && !cadId ? Cont.retomar(hist, x.body || '') : '';
  if (volta) {
    await esperar();
    const [s] = await sql`select (select max(id) from messages where conversation_id = ${conv} and direction = 'in') ult, assignee_id from conversations where id = ${conv}`;
    if (s.ult !== msgId || s.assignee_id) return 'descartada';
    await gravar(conv, 'out', volta, null, x.nome);
    return 'retomada';
  }
  const falaCliente = hist.filter((m: any) => m.direction === 'in').map((m: any) => m.body ?? '').join(' ') + ' ' + sabe.fonte;
  const contents: any[] = [];
  for (const m of hist.slice(-50)) {
    const role = m.direction === 'in' ? 'user' : 'model', t = (m.direction === 'in' && m.type === 'audio' ? '[mandou áudio] ' : '') + (m.direction === 'in' && fluxo ? Cad.mascarar(m.body || `[${m.type}]`) : m.body || `[${({ video: 'vídeo enviado', image: 'imagem enviada', document: 'documento enviado', audio: 'áudio enviado' } as Record<string, string>)[m.type] ?? 'sem texto'}]`);
    const u = contents.at(-1);
    if (u?.role === role) u.parts[0].text += '\n' + t; else contents.push({ role, parts: [{ text: t }] });
  }
  if (contents[0]?.role === 'model') contents.shift();
  let entrada = 0, saida = 0, modelo = '', tent = 0, erro = '';
  try {
    if (!/^(AIza|AQ\.)/.test(cofre?.valor ?? '')) throw new Error('chave do Gemini ausente');
    while (tent < 3) {
      tent++;
      const r = await gemini(cofre.valor, system, contents, lic ? Cad.ETAPAS_LIC : undefined);
      entrada += r.entrada; saida += r.saida; modelo = r.modelo;
      let o: any; try { o = JSON.parse(r.texto); } catch { erro = 'resposta fora do formato'; continue; }
      let etapa: string = lic && o.lic_etapa in Cad.LIC ? o.lic_etapa : '';
      if (lic && !etapa && Con.abreLicenciado(sabe, x.body || '') && !Cont.etapaJaFeita('busca', hist)) etapa = 'busca';
      if (lic) etapa = Cad.travarLic(etapa, hist as any[], x.body || '');
      const ms = o.mensagens ?? [];
      const feitas = (etapa ? ['ok'] : fluxo && /pedir_fatura/.test(ms) ? [ms.join('\n\n')] : ms).map((t: string) => preencher(fluxo ? Cad.expandir(String(t).trim(), Cont.jaPediuFatura(hist) ? Cont.FATURA_CURTA : undefined) : String(t).trim(), pecas, x, falaCliente)).filter((p: any) => p.out || p.erros.length).slice(0, 3);
      const erros = feitas.flatMap((p: any) => p.erros);
      const refeita = !!etapa && Cont.etapaJaFeita(etapa, hist);
      if (tent < 2 && refeita) erros.push(`a etapa ${etapa} já foi feita nesta conversa; use a próxima etapa da ordem ou "nenhuma"`);
      if (tent < 2 && !etapa && Cont.repetida(feitas.map((p: any) => p.out).join(' '), hist)) erros.push('você já fez essa pergunta e a pessoa já respondeu; aproveite a resposta dela e siga adiante');
      const jaSabe = etapa ? '' : Con.perguntaRepetida(feitas.map((p: any) => p.out).join(' '), sabe);
      if (tent < 3 && jaSabe) erros.push(`a pessoa já informou isso, não pergunte: "${jaSabe}". Use o que já sabemos e siga para o próximo passo`);
      if (!feitas.length) erros.push('nenhuma mensagem');
      if (erros.length) {
        erro = erros.join('; ');
        contents.push({ role: 'model', parts: [{ text: r.texto || '{}' }] }, { role: 'user', parts: [{ text: `[SISTEMA, não é o cliente] Resposta recusada: ${erro}. Reescreva a resposta ao cliente corrigindo isso, sem deixar de responder o que ele perguntou por último.` }] });
        continue;
      }
      // Se o cliente escreveu de novo ou um humano entrou enquanto a IA pensava, esta resposta é descartada.
      const [s] = await sql`select (select max(id) from messages where conversation_id = ${conv} and direction = 'in') ult, assignee_id from conversations where id = ${conv}`;
      if (s.ult !== msgId || s.assignee_id) { erro = 'descartada'; return 'descartada'; }
      erro = '';
      await sql`insert into ia_conversas (conversation_id) values (${conv}) on conflict do nothing`;
      // Uma mensagem só por resposta: a Meta conta cada mensagem na cota grátis mensal.
      let final = feitas.map((f: any) => f.out).join('\n\n');
      if (etapa) final = refeita ? Cont.curta(etapa) : Cad.textoLic(etapa, !hist.some((m: any) => m.direction === 'out'));
      if (fluxo && !etapa && !o.passar_humano) final += Con.proximo(final, x.body || '', hist, sabe, Cad.MSG.fatura);
      if (refeita) etapa = '';
      // Sem emoji nas respostas das atendentes (pedido do Luiz): remove qualquer emoji que escape das instruções.
      const EMO = '[\\p{Extended_Pictographic}\\u{1F1E6}-\\u{1F1FF}\\u{FE0F}\\u{200D}\\u{20E3}]';
      final = final.replace(new RegExp(`(?<=[\\p{L}\\d])\\s*${EMO}+\\s*(?=\\p{Lu})`, 'gu'), '. ').replace(new RegExp(EMO, 'gu'), '').replace(/[ \t]+([.,!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').trim();
      const voz = o.formato === 'audio' ? await falar(cofre.valor, final.replace(/\[\[video:[a-z]+\]\]/gi, '').trim(), x.voz) : null;   // o marcador de vídeo não é lido em voz alta
      if (voz?.erro) erro = 'voz: ' + voz.erro.slice(0, 250);   // sem cota de voz: a resposta sai por escrito
      // Espera o tempo humano antes de enviar; se o cliente escreveu de novo ou a equipe assumiu, descarta.
      await esperar();
      const [s2] = await sql`select (select max(id) from messages where conversation_id = ${conv} and direction = 'in') ult, assignee_id from conversations where id = ${conv}`;
      if (s2.ult !== msgId || s2.assignee_id) { erro = 'descartada'; return 'descartada'; }
      await gravar(conv, 'out', final, voz?.url ?? null, x.nome);
      const nota = voz?.url ? anotar(feitas.map((f: any) => f.precos)) : '';
      if (nota) await gravar(conv, 'out', nota, null, x.nome);   // preço falado também vai por escrito
      const filtros = ([['O que busca', 'busca'], ['Formar carteira de clientes', 'perfil'], ['Investir cerca de R$ 200 por mês', 'disposicao']] as const).map(([t, e]) => `${t}: ${Cont.respostaA(e, hist) || 'não respondeu'}`).join('\n');
      if (cadId && final.includes(Cad.MSG.documento)) await sql`update cadastros_igreen set status = 'aguardando_documento', atualizado_em = now() where id = ${cadId} and status = 'aguardando_fatura'`;
      if (etapa === 'horario') await passar(conv, 'marcar apresentação de negócio (licenciado)', `Dia e horário pedidos: ${x.body}\n${filtros}\nConfirme o horário com a pessoa por aqui.`, x.nome, true);
      else if (etapa === 'link') await passar(conv, 'quer se cadastrar como licenciado', `Recebeu o valor e o link oficial para se cadastrar.\n${filtros}`, x.nome, true);
      else if (etapa === 'cliente') await gravar(conv, 'note', 'Gostou da licença, mas não pode investir agora. Recebeu a oferta de entrar como cliente. Vale retomar a licença mais à frente.');
      else if (o.passar_humano && !etapa) await passar(conv, o.motivo || 'não informado', o.resumo || '', x.nome, !!cadId || /licenci/i.test(`${o.motivo} ${o.resumo}`));
      return 'ok';
    }
    throw new Error(erro);
  } catch (e) {
    erro = String((e as Error).message ?? e).slice(0, 300);
    await esperar();
    await gravar(conv, 'out', 'Vou chamar alguém da nossa equipe para continuar com você, tá?', null, x.nome);
    await passar(conv, 'falha da IA', erro, x.nome);
    return 'falha: ' + erro;
  } finally {
    await sql`insert into ia_uso (conversation_id, modelo, tokens_entrada, tokens_saida, tentativas, erro) values (${conv}, ${modelo}, ${entrada}, ${saida}, ${tent}, ${erro || null})`;
  }
}

// Tela de treino: o administrador grava um áudio como se fosse o cliente.
const ORIGENS = ['https://luizcastrosax.github.io', 'http://localhost:3000'];
async function treinoAudio(req: Request, interno: boolean) {
  if (!interno) {
    const [k] = await sql`select value from settings where key = 'jwt_secret'`;
    const { payload } = await jwtVerify((req.headers.get('authorization') || '').replace(/^Bearer /, ''), new TextEncoder().encode(k.value), { algorithms: ['HS256'] });
    const [u] = await sql`select role from users where id = ${Number(payload.sub)} and active = 1`;
    if (u?.role !== 'admin') throw new Error('sem permissão');
  }
  const b = await req.json();
  const mime = String(b.mime || '').split(';')[0], fone = '55' + String(b.fone || '').replace(/\D/g, '').slice(-11);
  if (!/^audio\/[\w.+-]+$/.test(mime) || typeof b.audio !== 'string' || b.audio.length > 8_000_000 || fone.length < 12) throw new Error('áudio inválido');
  const [ag] = await sql`select a.canal_id, ch.default_department_id dep from ia_agentes a join channels ch on ch.id = a.canal_id where a.apenas_treino and ch.access_token is null and a.canal_id = ${Number(b.canal) || 0}`;
  if (!ag) throw new Error('canal de treino não encontrado');
  const url = await guardar(deB64(b.audio), mime, mime.split('/')[1].replace(/[^a-z0-9]/gi, ''));
  let [ct] = await sql`select id from contacts where wa_id = ${fone}`;
  if (!ct) [ct] = await sql`insert into contacts (wa_id, name) values (${fone}, ${String(b.nome || 'Cliente Treino').slice(0, 60)}) returning id`;
  let [cv] = await sql`select id from conversations where contact_id = ${ct.id} and channel_id = ${ag.canal_id} and status <> 'resolved' order by id desc limit 1`;
  if (!cv) [cv] = await sql`insert into conversations (contact_id, channel_id, department_id, status) values (${ct.id}, ${ag.canal_id}, ${ag.dep}, 'queued') returning id`;
  await sql`update conversations set last_message_at = now(), last_inbound_at = now(), last_message_preview = '🎤 Áudio', unread = unread + 1 where id = ${cv.id}`;
  await sql`insert into messages (conversation_id, direction, type, media_url, media_mime, wa_message_id, status) values (${cv.id}, 'in', 'audio', ${url}, ${mime}, ${'simin.' + crypto.randomUUID()}, 'received')`;
  return cv.id;
}

async function admin(req: Request) {
  const [k] = await sql`select value from settings where key = 'jwt_secret'`;
  const { payload } = await jwtVerify((req.headers.get('authorization') || '').replace(/^Bearer /, ''), new TextEncoder().encode(k.value), { algorithms: ['HS256'] });
  const [u] = await sql`select id, role from users where id = ${Number(payload.sub)} and active = 1`;
  if (u?.role !== 'admin') throw new ErroBiblioteca(403, 'sem permissão');
  return u.id as number;
}

Deno.serve(async (req) => {
  const caminho = new URL(req.url).pathname;
  if (caminho.endsWith('/biblioteca')) {   // Biblioteca de conhecimento (painel, só administrador)
    const og = req.headers.get('origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ORIGENS.includes(og) ? og : ORIGENS[0], 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    try {
      let uid: number;
      try { uid = await admin(req); } catch (e) { throw e instanceof ErroBiblioteca ? e : new ErroBiblioteca(401, 'faça login de novo'); }
      const [cofre] = await sql`select valor from public.config_privada where chave = 'ia_api_key'`;
      const r = await rotaBiblioteca(sql, await req.json().catch(() => ({})), uid, cofre?.valor ?? '');
      return new Response(JSON.stringify(r), { headers: { ...cors, 'Content-Type': 'application/json' } });
    } catch (e) {
      const st = e instanceof ErroBiblioteca ? e.status : 500;
      if (st === 500) console.error('[biblioteca]', e);
      return new Response(JSON.stringify({ erro: st === 500 ? 'falha na biblioteca' : (e as Error).message }), { status: st, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
  }
  const treino = caminho.endsWith('/treino-audio'), og = req.headers.get('origin') || '';
  const cors = { 'Access-Control-Allow-Origin': ORIGENS.includes(og) ? og : ORIGENS[0], 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST' };
  if (treino && req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const [s] = await sql`select value from settings where key = 'ia_secret'`;
  const interno = !!s?.value && req.headers.get('x-ia-segredo') === s.value;
  if (treino) {
    try { return new Response(JSON.stringify({ conversation: { id: await treinoAudio(req, interno) } }), { headers: { ...cors, 'Content-Type': 'application/json' } }); }
    catch (e) { return new Response(JSON.stringify({ error: (e as Error).message }), { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } }); }
  }
  if (!interno) return json({ ok: false }, 401);
  const { id } = await req.json().catch(() => ({}));
  if (!Number.isInteger(id)) return json({ ok: false }, 400);
  // Responde em segundo plano: o banco não fica esperando os 30-40 s.
  const tarefa = responder(id).then(r => console.log('[ia]', id, r)).catch(e => console.error('[ia]', id, e));
  // @ts-ignore EdgeRuntime existe no Supabase Edge Runtime
  if (typeof EdgeRuntime !== 'undefined') { EdgeRuntime.waitUntil(tarefa); return json({ ok: true, r: 'agendada' }); }
  await tarefa; return json({ ok: true });
});


