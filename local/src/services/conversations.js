// Núcleo do atendimento: entrada de mensagens, filas, distribuição,
// envio, transferência e encerramento. Toda regra de negócio de ticket
// mora aqui; as rotas HTTP apenas chamam estas funções.
const { db, audit, nowSql } = require('../db');
const wa = require('../whatsapp/cloudApi');
const rt = require('../realtime');
const { hasPerm } = require('../auth');

const TZ = process.env.TZ_BUSINESS || 'America/Sao_Paulo';
const WINDOW_MS = 24 * 60 * 60 * 1000;

const CONV_SELECT = `
  SELECT c.*, ct.name AS contact_name, ct.wa_id, ch.name AS channel_name, ch.display_phone,
         u.name AS assignee_name, d.name AS department_name, d.color AS department_color,
         (SELECT group_concat(t.id || ':' || t.name || ':' || t.color, '|')
            FROM conversation_tags x JOIN tags t ON t.id = x.tag_id WHERE x.conversation_id = c.id) AS tags_raw
  FROM conversations c
  JOIN contacts ct ON ct.id = c.contact_id
  JOIN channels ch ON ch.id = c.channel_id
  LEFT JOIN users u ON u.id = c.assignee_id
  LEFT JOIN departments d ON d.id = c.department_id`;

function shape(row) {
  if (!row) return null;
  row.tags = row.tags_raw ? row.tags_raw.split('|').map(s => { const [id, name, color] = s.split(':'); return { id: +id, name, color }; }) : [];
  delete row.tags_raw;
  row.window_open = !!row.last_inbound_at && Date.now() - Date.parse(row.last_inbound_at + 'Z') < WINDOW_MS;
  return row;
}

function getConversation(id) {
  return shape(db.prepare(`${CONV_SELECT} WHERE c.id = ?`).get(id));
}

function userDepartments(userId) {
  return db.prepare('SELECT department_id FROM user_departments WHERE user_id = ?').all(userId).map(r => r.department_id);
}

function canAccess(user, conv) {
  if (!conv) return false;
  if (hasPerm(user, 'inbox.ver_todos')) return true;
  if (conv.assignee_id === user.id) return true;
  return !conv.assignee_id && userDepartments(user.id).includes(conv.department_id);
}

// Lista com filtros avançados.
function listConversations(user, f = {}) {
  const where = [];
  const args = [];
  const seeAll = hasPerm(user, 'inbox.ver_todos');
  if (f.box === 'mine') { where.push('c.assignee_id = ?'); args.push(user.id); }
  if (f.box === 'queue') { where.push("c.status = 'queued'"); }
  if (!seeAll) {
    const deps = userDepartments(user.id);
    where.push(`(c.assignee_id = ? OR (c.assignee_id IS NULL AND c.department_id IN (${deps.map(() => '?').join(',') || 'NULL'})))`);
    args.push(user.id, ...deps);
  }
  if (f.status) { where.push('c.status = ?'); args.push(f.status); }
  else if (f.box !== 'all') where.push("c.status != 'resolved'");
  if (f.channel) { where.push('c.channel_id = ?'); args.push(+f.channel); }
  if (f.department) { where.push('c.department_id = ?'); args.push(+f.department); }
  if (f.assignee) { where.push('c.assignee_id = ?'); args.push(+f.assignee); }
  if (f.priority) { where.push('c.priority = ?'); args.push(f.priority); }
  if (f.tag) { where.push('EXISTS (SELECT 1 FROM conversation_tags x WHERE x.conversation_id = c.id AND x.tag_id = ?)'); args.push(+f.tag); }
  if (f.unread === '1') where.push('c.unread > 0');
  if (f.q) {
    where.push(`(ct.name LIKE ? OR ct.wa_id LIKE ? OR c.id = ? OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.body LIKE ?))`);
    const like = `%${f.q}%`;
    args.push(like, like, +f.q || -1, like);
  }
  if (f.from) { where.push('c.created_at >= ?'); args.push(f.from); }
  if (f.to) { where.push('c.created_at <= ?'); args.push(f.to + ' 23:59:59'); }
  const sql = `${CONV_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, c.last_message_at DESC LIMIT 300`;
  return db.prepare(sql).all(...args).map(shape);
}

function listMessages(conversationId, beforeId) {
  const rows = db.prepare(`
    SELECT m.*, u.name AS author_name FROM messages m LEFT JOIN users u ON u.id = m.author_id
    WHERE m.conversation_id = ? ${beforeId ? 'AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT 100`)
    .all(...(beforeId ? [conversationId, beforeId] : [conversationId]));
  return rows.reverse();
}

function insertMessage(m) {
  const id = db.prepare(`INSERT INTO messages (conversation_id, direction, type, body, media_url, media_mime, wa_message_id, status, error, author_id)
    VALUES (@conversation_id, @direction, @type, @body, @media_url, @media_mime, @wa_message_id, @status, @error, @author_id)`).run({
    type: 'text', body: null, media_url: null, media_mime: null, wa_message_id: null, status: 'sent', error: null, author_id: null, ...m,
  }).lastInsertRowid;
  return db.prepare('SELECT m.*, u.name AS author_name FROM messages m LEFT JOIN users u ON u.id = m.author_id WHERE m.id = ?').get(id);
}

function touch(convId, preview, extra = '') {
  db.prepare(`UPDATE conversations SET last_message_at = datetime('now'), last_message_preview = ? ${extra} WHERE id = ?`)
    .run(String(preview || '').slice(0, 120), convId);
}

function systemMessage(convId, text) {
  const msg = insertMessage({ conversation_id: convId, direction: 'system', body: text, status: 'sent' });
  rt.emitConversation(getConversation(convId), 'message:new', { message: msg });
  return msg;
}

function upsertContact(waId, name) {
  const found = db.prepare('SELECT * FROM contacts WHERE wa_id = ?').get(waId);
  if (found) {
    if (name && !found.name) db.prepare('UPDATE contacts SET name = ? WHERE id = ?').run(name, found.id);
    return db.prepare('SELECT * FROM contacts WHERE id = ?').get(found.id);
  }
  const id = db.prepare('INSERT INTO contacts (wa_id, name) VALUES (?, ?)').run(waId, name || null).lastInsertRowid;
  return db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
}

function findActiveConversation(contactId, channelId) {
  return db.prepare("SELECT * FROM conversations WHERE contact_id = ? AND channel_id = ? AND status != 'resolved' ORDER BY id DESC LIMIT 1")
    .get(contactId, channelId);
}

function openConversation(contact, channel, status = 'queued') {
  const id = db.prepare('INSERT INTO conversations (contact_id, channel_id, department_id, status) VALUES (?,?,?,?)')
    .run(contact.id, channel.id, channel.default_department_id, status).lastInsertRowid;
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
}

function isBusinessOpen(channel, date = new Date()) {
  if (!channel.business_hours) return true;
  let hours;
  try { hours = JSON.parse(channel.business_hours); } catch { return true; }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date).map(p => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const slot = hours[day];
  if (!slot) return false;
  const hm = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
  return hm >= slot[0] && hm < slot[1];
}

// Distribuição automática: atendente online do setor com menos atendimentos
// abertos e abaixo do limite. Empate decide quem recebeu há mais tempo.
function autoAssign(convId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId);
  if (!conv || conv.assignee_id || !conv.department_id) return null;
  const agent = db.prepare(`
    SELECT u.id, u.name,
      (SELECT COUNT(*) FROM conversations c WHERE c.assignee_id = u.id AND c.status IN ('open','pending')) AS load,
      (SELECT MAX(c.created_at) FROM conversations c WHERE c.assignee_id = u.id) AS last_got
    FROM users u JOIN user_departments ud ON ud.user_id = u.id
    WHERE ud.department_id = ? AND u.active = 1 AND u.status = 'online'
    GROUP BY u.id HAVING load < u.max_concurrent
    ORDER BY load ASC, last_got ASC LIMIT 1`).get(conv.department_id);
  if (!agent) return null;
  db.prepare("UPDATE conversations SET assignee_id = ?, status = 'open' WHERE id = ?").run(agent.id, convId);
  systemMessage(convId, `Atendimento distribuído automaticamente para ${agent.name}.`);
  rt.emitConversation(getConversation(convId), 'conversation:assigned');
  return agent;
}

// Redistribui a fila (chamado quando alguém fica online ou encerra ticket).
function drainQueue() {
  const queued = db.prepare(`SELECT c.id FROM conversations c JOIN channels ch ON ch.id = c.channel_id
    WHERE c.status = 'queued' AND c.assignee_id IS NULL AND ch.auto_assign = 1 ORDER BY c.created_at`).all();
  for (const q of queued) autoAssign(q.id);
}

async function sendAuto(conv, channel, contact, text) {
  try {
    const r = await wa.sendText(channel, contact.wa_id, text);
    const msg = insertMessage({ conversation_id: conv.id, direction: 'out', body: text, wa_message_id: r.id, status: r.simulated ? 'delivered' : 'sent' });
    rt.emitConversation(getConversation(conv.id), 'message:new', { message: msg });
  } catch (e) {
    systemMessage(conv.id, `Falha na mensagem automática: ${e.message}`);
  }
}

// Mensagem recebida do cliente (webhook ou simulador).
async function handleInbound({ channel, from, name, waMessageId, type = 'text', body, mediaUrl, mime }) {
  if (waMessageId && db.prepare('SELECT 1 FROM messages WHERE wa_message_id = ?').get(waMessageId)) return null; // idempotência
  const contact = upsertContact(from, name);
  if (contact.blocked) return null;

  let conv = findActiveConversation(contact.id, channel.id);
  const isNew = !conv;
  if (isNew) conv = openConversation(contact, channel);

  const msg = insertMessage({
    conversation_id: conv.id, direction: 'in', type, body, media_url: mediaUrl, media_mime: mime,
    wa_message_id: waMessageId || null, status: 'received',
  });
  // Pendente volta a andar: com dono → aberto; sem dono (ex.: resposta a campanha) → fila.
  const reopen = conv.status === 'pending' ? (conv.assignee_id ? ", status = 'open'" : ", status = 'queued'") : '';
  touch(conv.id, body || `[${type}]`, ", unread = unread + 1, last_inbound_at = datetime('now')" + reopen);
  rt.emitConversation(getConversation(conv.id), isNew ? 'conversation:new' : 'message:new', { message: msg });
  if (!isNew && reopen.includes('queued') && channel.auto_assign) autoAssign(conv.id);

  if (isNew) {
    const open = isBusinessOpen(channel);
    const text = open ? channel.greeting : channel.away_message;
    if (text) await sendAuto(conv, channel, contact, text);
    if (open && channel.auto_assign) autoAssign(conv.id);
  }
  return { conversation: getConversation(conv.id), message: msg };
}

function renderVars(text, conv, user) {
  return String(text || '')
    .replaceAll('{nome}', conv.contact_name?.split(' ')[0] || '')
    .replaceAll('{atendente}', user?.name?.split(' ')[0] || '');
}

// Envio pelo atendente: texto, mídia ou template.
async function sendMessage(conv, user, { type = 'text', body, mediaUrl, mime, templateId, params = [] }) {
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(conv.channel_id);
  const to = conv.wa_id;
  let template = null;
  if (templateId) {
    template = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId);
    if (!template) throw new Error('template não encontrado');
  } else if (!conv.window_open && !wa.isSimulated(channel)) {
    const e = new Error('Janela de 24h fechada: o cliente não fala há mais de 24h. Use um template aprovado.');
    e.status = 422;
    throw e;
  }

  const text = template
    ? template.preview.replace(/\{\{(\d+)\}\}/g, (_, n) => params[n - 1] ?? '')
    : renderVars(body, conv, user);
  const msg = insertMessage({
    conversation_id: conv.id, direction: 'out', type: template ? 'template' : type, body: text,
    media_url: mediaUrl || null, media_mime: mime || null, status: 'pending', author_id: user?.id || null,
  });

  let result;
  try {
    if (template) result = await wa.sendTemplate(channel, to, template.name, template.language, params);
    else if (type !== 'text') result = await wa.sendMedia(channel, to, type, mediaUrl, text);
    else result = await wa.sendText(channel, to, text);
    db.prepare('UPDATE messages SET status = ?, wa_message_id = ? WHERE id = ?')
      .run(result.simulated ? 'delivered' : 'sent', result.id || null, msg.id);
  } catch (e) {
    db.prepare("UPDATE messages SET status = 'failed', error = ? WHERE id = ?").run(e.message, msg.id);
  }

  const sets = [];
  if (user && !conv.first_response_at) sets.push("first_response_at = datetime('now')");
  if (user && conv.status === 'queued') sets.push(`assignee_id = ${Number(user.id)}`, "status = 'open'");
  touch(conv.id, text || `[${type}]`, sets.length ? ', ' + sets.join(', ') : '');

  const saved = db.prepare('SELECT m.*, u.name AS author_name FROM messages m LEFT JOIN users u ON u.id = m.author_id WHERE m.id = ?').get(msg.id);
  rt.emitConversation(getConversation(conv.id), 'message:new', { message: saved });
  return saved;
}

function addNote(conv, user, body) {
  const msg = insertMessage({ conversation_id: conv.id, direction: 'note', body, author_id: user.id });
  rt.emitConversation(getConversation(conv.id), 'message:new', { message: msg });
  return msg;
}

function transfer(conv, user, { toUserId, toDepartmentId, note }) {
  const parts = [];
  if (toDepartmentId) {
    const d = db.prepare('SELECT * FROM departments WHERE id = ?').get(toDepartmentId);
    if (!d) throw new Error('setor inválido');
    db.prepare('UPDATE conversations SET department_id = ? WHERE id = ?').run(d.id, conv.id);
    parts.push(`setor ${d.name}`);
  }
  if (toUserId) {
    const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(toUserId);
    if (!u) throw new Error('atendente inválido');
    db.prepare("UPDATE conversations SET assignee_id = ?, status = 'open' WHERE id = ?").run(u.id, conv.id);
    parts.push(`atendente ${u.name}`);
  } else if (toDepartmentId) {
    db.prepare("UPDATE conversations SET assignee_id = NULL, status = 'queued' WHERE id = ?").run(conv.id);
  }
  systemMessage(conv.id, `${user.name} transferiu para ${parts.join(' / ')}${note ? ` — "${note}"` : ''}`);
  audit(user.id, 'transfer', 'conversation', conv.id, { toUserId, toDepartmentId });
  const updated = getConversation(conv.id);
  rt.emitConversation(updated, 'conversation:assigned', { previousAssignee: conv.assignee_id });
  if (!toUserId) autoAssign(conv.id);
  return getConversation(conv.id);
}

function setStatus(conv, user, status) {
  if (!['open', 'pending', 'resolved', 'queued'].includes(status)) throw new Error('status inválido');
  db.prepare(`UPDATE conversations SET status = ?, resolved_at = ${status === 'resolved' ? "datetime('now')" : 'NULL'} WHERE id = ?`).run(status, conv.id);
  const labels = { open: 'reaberto', pending: 'marcado como pendente', resolved: 'encerrado', queued: 'devolvido à fila' };
  if (status === 'queued') db.prepare('UPDATE conversations SET assignee_id = NULL WHERE id = ?').run(conv.id);
  systemMessage(conv.id, `Atendimento ${labels[status]} por ${user.name}.`);
  audit(user.id, 'status', 'conversation', conv.id, { status });
  const updated = getConversation(conv.id);
  rt.emitConversation(updated);
  if (status === 'resolved' || status === 'queued') drainQueue();
  return updated;
}

// Atualização de status vinda da Meta (sent/delivered/read/failed).
function updateMessageStatus(waMessageId, status, error) {
  const order = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  const msg = db.prepare('SELECT * FROM messages WHERE wa_message_id = ?').get(waMessageId);
  if (msg && (order[status] ?? 0) >= (order[msg.status] ?? 0)) {
    db.prepare('UPDATE messages SET status = ?, error = ? WHERE id = ?').run(status, error || null, msg.id);
    const conv = getConversation(msg.conversation_id);
    rt.emitConversation(conv, 'message:status', { messageId: msg.id, status });
  }
  db.prepare('UPDATE campaign_recipients SET status = ?, error = COALESCE(?, error) WHERE wa_message_id = ?')
    .run(status, error || null, waMessageId);
}

module.exports = {
  getConversation, listConversations, listMessages, canAccess, handleInbound, sendMessage, addNote,
  transfer, setStatus, autoAssign, drainQueue, updateMessageStatus, upsertContact, findActiveConversation,
  openConversation, systemMessage, isBusinessOpen, nowSql,
};
