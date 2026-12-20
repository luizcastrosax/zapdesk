// Inbox unificada, tickets, mensagens, transferência e agendamento.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const { db, audit } = require('../db');
const { requireAuth, hasPerm } = require('../auth');
const svc = require('../services/conversations');
const rt = require('../realtime');
const { wrap, fail } = require('./util');

const r = express.Router();
r.use(requireAuth());

const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname || '').toLowerCase()),
  }),
  limits: { fileSize: 16 * 1024 * 1024 },
});

function load(req) {
  const c = svc.getConversation(+req.params.id);
  if (!c) throw fail(404, 'conversa não encontrada');
  if (!svc.canAccess(req.user, c)) throw fail(403, 'sem acesso a esta conversa');
  return c;
}

r.get('/conversations', wrap((req, res) => res.json(svc.listConversations(req.user, req.query))));

r.get('/conversations/counts', wrap((req, res) => {
  const all = svc.listConversations(req.user, {});
  res.json({
    mine: all.filter(c => c.assignee_id === req.user.id).length,
    queue: all.filter(c => c.status === 'queued').length,
    pending: all.filter(c => c.status === 'pending').length,
    open: all.length,
  });
}));

r.get('/conversations/:id', wrap((req, res) => res.json(load(req))));

r.get('/conversations/:id/messages', wrap((req, res) => {
  const c = load(req);
  res.json(svc.listMessages(c.id, +req.query.before || null));
}));

r.post('/conversations/:id/read', wrap((req, res) => {
  const c = load(req);
  db.prepare('UPDATE conversations SET unread = 0 WHERE id = ?').run(c.id);
  res.json({ ok: true });
}));

r.post('/conversations/:id/messages', wrap(async (req, res) => {
  const c = load(req);
  const { body, templateId, params, type, mediaUrl, mime } = req.body;
  if (!body && !templateId && !mediaUrl) throw fail(400, 'mensagem vazia');
  res.json(await svc.sendMessage(c, req.user, { body, templateId, params, type, mediaUrl, mime }));
}));

// Upload de mídia: grava e envia como imagem/vídeo/áudio/documento.
r.post('/conversations/:id/media', upload.single('file'), wrap(async (req, res) => {
  const c = load(req);
  if (!req.file) throw fail(400, 'arquivo ausente');
  const mime = req.file.mimetype;
  const type = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document';
  const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const mediaUrl = `${base}/uploads/${req.file.filename}`;
  res.json(await svc.sendMessage(c, req.user, { type, body: req.body.caption || req.file.originalname, mediaUrl, mime }));
}));

r.post('/conversations/:id/notes', wrap((req, res) => {
  const c = load(req);
  if (!req.body.body) throw fail(400, 'nota vazia');
  res.json(svc.addNote(c, req.user, req.body.body));
}));

r.post('/conversations/:id/assign-me', wrap((req, res) => {
  const c = load(req);
  if (c.assignee_id && c.assignee_id !== req.user.id && !hasPerm(req.user, 'inbox.transferir')) throw fail(403, 'conversa já tem dono');
  db.prepare("UPDATE conversations SET assignee_id = ?, status = 'open' WHERE id = ?").run(req.user.id, c.id);
  svc.systemMessage(c.id, `${req.user.name} assumiu o atendimento.`);
  const u = svc.getConversation(c.id);
  rt.emitConversation(u, 'conversation:assigned');
  res.json(u);
}));

r.post('/conversations/:id/transfer', wrap((req, res) => {
  const c = load(req);
  if (c.assignee_id !== req.user.id && !hasPerm(req.user, 'inbox.transferir')) throw fail(403, 'só o responsável ou supervisor transfere');
  res.json(svc.transfer(c, req.user, req.body));
}));

r.post('/conversations/:id/status', wrap((req, res) => res.json(svc.setStatus(load(req), req.user, req.body.status))));

r.post('/conversations/:id/priority', wrap((req, res) => {
  const c = load(req);
  if (!['low', 'normal', 'high', 'urgent'].includes(req.body.priority)) throw fail(400, 'prioridade inválida');
  db.prepare('UPDATE conversations SET priority = ? WHERE id = ?').run(req.body.priority, c.id);
  const u = svc.getConversation(c.id);
  rt.emitConversation(u);
  res.json(u);
}));

r.put('/conversations/:id/tags', wrap((req, res) => {
  const c = load(req);
  const ids = (req.body.tagIds || []).map(Number);
  db.transaction(() => {
    db.prepare('DELETE FROM conversation_tags WHERE conversation_id = ?').run(c.id);
    const ins = db.prepare('INSERT OR IGNORE INTO conversation_tags VALUES (?, ?)');
    const insC = db.prepare('INSERT OR IGNORE INTO contact_tags VALUES (?, ?)');
    ids.forEach(t => { ins.run(c.id, t); insC.run(c.contact_id, t); }); // etiqueta também segmenta o contato
  })();
  const u = svc.getConversation(c.id);
  rt.emitConversation(u);
  res.json(u);
}));

r.post('/conversations/:id/rating', wrap((req, res) => {
  const c = load(req);
  const n = Math.max(1, Math.min(5, +req.body.rating || 0));
  db.prepare('UPDATE conversations SET rating = ? WHERE id = ?').run(n, c.id);
  res.json({ ok: true });
}));

// Histórico do contato (tickets anteriores).
r.get('/conversations/:id/history', wrap((req, res) => {
  const c = load(req);
  res.json(db.prepare(`SELECT c.id, c.status, c.created_at, c.resolved_at, ch.name channel_name, u.name assignee_name
    FROM conversations c JOIN channels ch ON ch.id = c.channel_id LEFT JOIN users u ON u.id = c.assignee_id
    WHERE c.contact_id = ? ORDER BY c.id DESC LIMIT 50`).all(c.contact_id));
}));

// ===== Agendamento de mensagens =====
r.get('/scheduled', wrap((req, res) => {
  const mine = hasPerm(req.user, 'inbox.ver_todos') ? '' : 'WHERE s.created_by = ?';
  res.json(db.prepare(`SELECT s.*, ct.name contact_name, ct.wa_id, u.name author_name, t.name template_name
    FROM scheduled_messages s JOIN conversations c ON c.id = s.conversation_id JOIN contacts ct ON ct.id = c.contact_id
    LEFT JOIN users u ON u.id = s.created_by LEFT JOIN templates t ON t.id = s.template_id
    ${mine} ORDER BY s.send_at DESC LIMIT 300`).all(...(mine ? [req.user.id] : [])));
}));

r.post('/conversations/:id/schedule', wrap((req, res) => {
  const c = load(req);
  const { body, templateId, params, sendAt } = req.body;
  const when = new Date(sendAt);
  if (isNaN(when) || when < Date.now() - 60_000) throw fail(400, 'data/hora inválida');
  if (!body && !templateId) throw fail(400, 'mensagem vazia');
  const id = db.prepare(`INSERT INTO scheduled_messages (conversation_id, body, template_id, params, send_at, created_by)
    VALUES (?,?,?,?,?,?)`).run(c.id, body || null, templateId || null, JSON.stringify(params || []),
    when.toISOString().slice(0, 19).replace('T', ' '), req.user.id).lastInsertRowid;
  svc.systemMessage(c.id, `${req.user.name} agendou uma mensagem para ${when.toLocaleString('pt-BR', { timeZone: process.env.TZ_BUSINESS || 'America/Sao_Paulo' })}.`);
  audit(req.user.id, 'schedule', 'scheduled_message', id);
  res.json({ id });
}));

r.delete('/scheduled/:id', wrap((req, res) => {
  const s = db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(+req.params.id);
  if (!s) throw fail(404, 'não encontrado');
  if (s.created_by !== req.user.id && !hasPerm(req.user, 'inbox.ver_todos')) throw fail(403, 'sem permissão');
  db.prepare("UPDATE scheduled_messages SET status = 'canceled' WHERE id = ? AND status = 'pending'").run(s.id);
  res.json({ ok: true });
}));

module.exports = r;
