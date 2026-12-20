import { TZ, all, audit, emitConversation, fail, get, hasPerm, isSimulated, userDepartments, wa } from './core.ts';
// ===================== Atendimento =====================
const WINDOW_MS = 24 * 3600 * 1000;
const CONV_SELECT = `
  select c.*, ct.name as contact_name, ct.wa_id, ch.name as channel_name, ch.display_phone,
         u.name as assignee_name, d.name as department_name, d.color as department_color,
         (select coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)), '[]')
            from conversation_tags x join tags t on t.id = x.tag_id where x.conversation_id = c.id) as tags
  from conversations c
  join contacts ct on ct.id = c.contact_id
  join channels ch on ch.id = c.channel_id
  left join users u on u.id = c.assignee_id
  left join departments d on d.id = c.department_id`;

function shape(row: any) {
  if (!row) return null;
  row.window_open = !!row.last_inbound_at && Date.now() - new Date(row.last_inbound_at).getTime() < WINDOW_MS;
  return row;
}
export async function getConversation(id: number) { return shape(await get(`${CONV_SELECT} where c.id = ?`, id)); }

export async function canAccess(user: any, conv: any) {
  if (!conv) return false;
  if (hasPerm(user, 'inbox.ver_todos')) return true;
  if (conv.assignee_id === user.id) return true;
  return !conv.assignee_id && (await userDepartments(user.id)).includes(conv.department_id);
}

export async function listConversations(user: any, f: Record<string, string> = {}) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.box === 'mine') { where.push('c.assignee_id = ?'); args.push(user.id); }
  if (f.box === 'queue') where.push("c.status = 'queued'");
  if (!hasPerm(user, 'inbox.ver_todos')) {
    where.push('(c.assignee_id = ? or (c.assignee_id is null and c.department_id = any(?::bigint[])))');
    args.push(user.id, await userDepartments(user.id));
  }
  if (f.status) { where.push('c.status = ?'); args.push(f.status); }
  else if (f.box !== 'all') where.push("c.status <> 'resolved'");
  if (f.channel) { where.push('c.channel_id = ?'); args.push(+f.channel); }
  if (f.department) { where.push('c.department_id = ?'); args.push(+f.department); }
  if (f.assignee) { where.push('c.assignee_id = ?'); args.push(+f.assignee); }
  if (f.priority) { where.push('c.priority = ?'); args.push(f.priority); }
  if (f.tag) { where.push('exists (select 1 from conversation_tags x where x.conversation_id = c.id and x.tag_id = ?)'); args.push(+f.tag); }
  if (f.unread === '1') where.push('c.unread > 0');
  if (f.q) {
    const like = `%${f.q}%`;
    where.push('(ct.name ilike ? or ct.wa_id ilike ? or c.id = ? or exists (select 1 from messages m where m.conversation_id = c.id and m.body ilike ?))');
    args.push(like, like, +f.q || -1, like);
  }
  if (f.from) { where.push('c.created_at >= ?::timestamptz'); args.push(`${f.from}T00:00:00-03:00`); }
  if (f.to) { where.push('c.created_at <= ?::timestamptz'); args.push(`${f.to}T23:59:59-03:00`); }
  const rows = await all(`${CONV_SELECT} ${where.length ? 'where ' + where.join(' and ') : ''}
    order by case c.priority when 'urgent' then 0 when 'high' then 1 else 2 end, c.last_message_at desc nulls last limit 300`, ...args);
  return rows.map(shape);
}

export async function listMessages(conversationId: number, beforeId?: number | null) {
  const rows = await all(`select m.*, u.name as author_name from messages m left join users u on u.id = m.author_id
    where m.conversation_id = ? ${beforeId ? 'and m.id < ?' : ''} order by m.id desc limit 100`, ...(beforeId ? [conversationId, beforeId] : [conversationId]));
  return rows.reverse();
}
const MSG_SELECT = 'select m.*, u.name as author_name from messages m left join users u on u.id = m.author_id where m.id = ?';
export async function insertMessage(m: any) {
  const r = await get(`insert into messages (conversation_id, direction, type, body, media_url, media_mime, wa_message_id, status, error, author_id)
    values (?,?,?,?,?,?,?,?,?,?) returning id`, m.conversation_id, m.direction, m.type || 'text', m.body ?? null, m.media_url ?? null,
    m.media_mime ?? null, m.wa_message_id ?? null, m.status || 'sent', m.error ?? null, m.author_id ?? null);
  return await get(MSG_SELECT, r.id);
}
async function touch(convId: number, preview: string, extra = '') {
  await all(`update conversations set last_message_at = now(), last_message_preview = ? ${extra} where id = ?`, String(preview || '').slice(0, 120), convId);
}
export async function systemMessage(convId: number, text: string) {
  const msg = await insertMessage({ conversation_id: convId, direction: 'system', body: text });
  emitConversation(await getConversation(convId), 'message:new', { message: msg });
  return msg;
}
export async function upsertContact(waId: string, name?: string) {
  const found = await get('select * from contacts where wa_id = ?', waId);
  if (found) {
    if (name && !found.name) await all('update contacts set name = ? where id = ?', name, found.id);
    return await get('select * from contacts where id = ?', found.id);
  }
  return await get('insert into contacts (wa_id, name) values (?, ?) returning *', waId, name || null);
}
export async function findActiveConversation(contactId: number, channelId: number) {
  return await get("select * from conversations where contact_id = ? and channel_id = ? and status <> 'resolved' order by id desc limit 1", contactId, channelId);
}
export async function openConversation(contact: any, channel: any, status = 'queued') {
  return await get('insert into conversations (contact_id, channel_id, department_id, status) values (?,?,?,?) returning *',
    contact.id, channel.id, channel.default_department_id, status);
}
export function isBusinessOpen(channel: any, date = new Date()) {
  if (!channel.business_hours) return true;
  let hours: any;
  try { hours = JSON.parse(channel.business_hours); } catch { return true; }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(date).map(p => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const slot = hours[day];
  if (!slot) return false;
  const hm = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
  return hm >= slot[0] && hm < slot[1];
}

// Distribuição: atendente online (visto nos últimos 3 min) com menos carga e abaixo do limite.
export async function autoAssign(convId: number) {
  const conv = await get('select * from conversations where id = ?', convId);
  if (!conv || conv.assignee_id || !conv.department_id) return null;
  const agent = await get(`select * from (
      select u.id, u.name, u.max_concurrent,
        (select count(*) from conversations c where c.assignee_id = u.id and c.status in ('open','pending')) as load,
        (select max(c.created_at) from conversations c where c.assignee_id = u.id) as last_got
      from users u join user_departments ud on ud.user_id = u.id
      where ud.department_id = ? and u.active = 1 and u.status = 'online' and u.last_seen_at > now() - interval '3 minutes') x
    where load < max_concurrent order by load asc, last_got asc nulls first limit 1`, conv.department_id);
  if (!agent) return null;
  await all("update conversations set assignee_id = ?, status = 'open' where id = ?", agent.id, convId);
  await systemMessage(convId, `Atendimento distribuído automaticamente para ${agent.name}.`);
  emitConversation(await getConversation(convId), 'conversation:assigned');
  return agent;
}
export async function drainQueue() {
  const queued = await all(`select c.id from conversations c join channels ch on ch.id = c.channel_id
    where c.status = 'queued' and c.assignee_id is null and ch.auto_assign = 1 order by c.created_at`);
  for (const q of queued) await autoAssign(q.id);
}

async function sendAuto(conv: any, channel: any, contact: any, text: string) {
  try {
    const r: any = await wa.sendText(channel, contact.wa_id, text);
    const msg = await insertMessage({ conversation_id: conv.id, direction: 'out', body: text, wa_message_id: r.id, status: r.simulated ? 'delivered' : 'sent' });
    emitConversation(await getConversation(conv.id), 'message:new', { message: msg });
  } catch (e) {
    await systemMessage(conv.id, `Falha na mensagem automática: ${(e as Error).message}`);
  }
}

export async function handleInbound(o: { channel: any; from: string; name?: string; waMessageId?: string; type?: string; body?: string | null; mediaUrl?: string | null; mime?: string | null }) {
  const { channel, from, name, waMessageId, type = 'text', body, mediaUrl, mime } = o;
  if (waMessageId && await get('select 1 from messages where wa_message_id = ?', waMessageId)) return null;
  const contact = await upsertContact(from, name);
  if (contact.blocked) return null;
  let conv = await findActiveConversation(contact.id, channel.id);
  const isNew = !conv;
  if (isNew) conv = await openConversation(contact, channel);
  const msg = await insertMessage({ conversation_id: conv.id, direction: 'in', type, body, media_url: mediaUrl, media_mime: mime, wa_message_id: waMessageId || null, status: 'received' });
  const reopen = conv.status === 'pending' ? (conv.assignee_id ? ", status = 'open'" : ", status = 'queued'") : '';
  await touch(conv.id, body || `[${type}]`, ', unread = unread + 1, last_inbound_at = now()' + reopen);
  emitConversation(await getConversation(conv.id), isNew ? 'conversation:new' : 'message:new', { message: msg });
  if (!isNew && reopen.includes('queued') && channel.auto_assign) await autoAssign(conv.id);
  if (isNew) {
    const open = isBusinessOpen(channel);
    const text = open ? channel.greeting : channel.away_message;
    if (text) await sendAuto(conv, channel, contact, text);
    if (open && channel.auto_assign) await autoAssign(conv.id);
  }
  return { conversation: await getConversation(conv.id), message: msg };
}

function renderVars(text: string, conv: any, user: any) {
  return String(text || '').replaceAll('{nome}', conv.contact_name?.split(' ')[0] || '').replaceAll('{atendente}', user?.name?.split(' ')[0] || '');
}

export async function sendMessage(conv: any, user: any, o: { type?: string; body?: string; mediaUrl?: string; mime?: string; templateId?: number; params?: unknown[] }) {
  const { type = 'text', body, mediaUrl, mime, templateId, params = [] } = o;
  const channel = await get('select * from channels where id = ?', conv.channel_id);
  let template: any = null;
  if (templateId) {
    template = await get('select * from templates where id = ?', templateId);
    if (!template) throw fail(400, 'template não encontrado');
  } else if (!conv.window_open && !isSimulated(channel)) {
    throw fail(422, 'Janela de 24h fechada: o cliente não fala há mais de 24h. Use um template aprovado.');
  }
  const text = template ? template.preview.replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => String(params[+n - 1] ?? '')) : renderVars(body || '', conv, user);
  const msg = await insertMessage({ conversation_id: conv.id, direction: 'out', type: template ? 'template' : type, body: text,
    media_url: mediaUrl || null, media_mime: mime || null, status: 'pending', author_id: user?.id || null });
  try {
    let r: any;
    if (template) r = await wa.sendTemplate(channel, conv.wa_id, template.name, template.language, params);
    else if (type !== 'text') r = await wa.sendMedia(channel, conv.wa_id, type, mediaUrl!, text);
    else r = await wa.sendText(channel, conv.wa_id, text);
    await all('update messages set status = ?, wa_message_id = ? where id = ?', r.simulated ? 'delivered' : 'sent', r.id || null, msg.id);
  } catch (e) {
    await all("update messages set status = 'failed', error = ? where id = ?", (e as Error).message, msg.id);
  }
  const sets: string[] = [];
  if (user && !conv.first_response_at) sets.push('first_response_at = now()');
  if (user && conv.status === 'queued') sets.push(`assignee_id = ${Number(user.id)}`, "status = 'open'");
  await touch(conv.id, text || `[${type}]`, sets.length ? ', ' + sets.join(', ') : '');
  const saved = await get(MSG_SELECT, msg.id);
  emitConversation(await getConversation(conv.id), 'message:new', { message: saved });
  return saved;
}

export async function addNote(conv: any, user: any, body: string) {
  const msg = await insertMessage({ conversation_id: conv.id, direction: 'note', body, author_id: user.id });
  emitConversation(await getConversation(conv.id), 'message:new', { message: msg });
  return msg;
}

export async function transfer(conv: any, user: any, { toUserId, toDepartmentId, note }: any) {
  const parts: string[] = [];
  if (toDepartmentId) {
    const d = await get('select * from departments where id = ?', toDepartmentId);
    if (!d) throw fail(400, 'setor inválido');
    await all('update conversations set department_id = ? where id = ?', d.id, conv.id);
    parts.push(`setor ${d.name}`);
  }
  if (toUserId) {
    const u = await get('select * from users where id = ? and active = 1', toUserId);
    if (!u) throw fail(400, 'atendente inválido');
    await all("update conversations set assignee_id = ?, status = 'open' where id = ?", u.id, conv.id);
    parts.push(`atendente ${u.name}`);
  } else if (toDepartmentId) {
    await all("update conversations set assignee_id = null, status = 'queued' where id = ?", conv.id);
  }
  await systemMessage(conv.id, `${user.name} transferiu para ${parts.join(' / ')}${note ? ` — "${note}"` : ''}`);
  await audit(user.id, 'transfer', 'conversation', conv.id, { toUserId, toDepartmentId });
  emitConversation(await getConversation(conv.id), 'conversation:assigned', { previousAssignee: conv.assignee_id });
  if (!toUserId) await autoAssign(conv.id);
  return await getConversation(conv.id);
}

export async function setStatus(conv: any, user: any, status: string) {
  if (!['open', 'pending', 'resolved', 'queued'].includes(status)) throw fail(400, 'status inválido');
  await all(`update conversations set status = ?, resolved_at = ${status === 'resolved' ? 'now()' : 'null'} where id = ?`, status, conv.id);
  if (status === 'queued') await all('update conversations set assignee_id = null where id = ?', conv.id);
  const labels: Record<string, string> = { open: 'reaberto', pending: 'marcado como pendente', resolved: 'encerrado', queued: 'devolvido à fila' };
  await systemMessage(conv.id, `Atendimento ${labels[status]} por ${user.name}.`);
  await audit(user.id, 'status', 'conversation', conv.id, { status });
  const updated = await getConversation(conv.id);
  emitConversation(updated);
  if (status === 'resolved' || status === 'queued') await drainQueue();
  return updated;
}

export async function updateMessageStatus(waMessageId: string, status: string, error?: string) {
  const order: Record<string, number> = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  const msg = await get('select * from messages where wa_message_id = ?', waMessageId);
  if (msg && (order[status] ?? 0) >= (order[msg.status] ?? 0)) {
    await all('update messages set status = ?, error = ? where id = ?', status, error || null, msg.id);
    emitConversation(await getConversation(msg.conversation_id), 'message:status', { messageId: msg.id, status });
  }
  await all('update campaign_recipients set status = ?, error = coalesce(?, error) where wa_message_id = ?', status, error || null, waMessageId);
}

