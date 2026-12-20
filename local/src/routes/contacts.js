// Gestão de contatos: busca, filtros, etiquetas, importação/exportação CSV.
const express = require('express');
const multer = require('multer');
const { db, audit } = require('../db');
const { requireAuth, requirePerm } = require('../auth');
const svc = require('../services/conversations');
const { wrap, fail, parseCsv, toCsv, normalizePhone } = require('./util');

const r = express.Router();
r.use(requireAuth());
const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

function contactQuery(f) {
  const where = [];
  const args = [];
  if (f.q) { where.push('(c.name LIKE ? OR c.wa_id LIKE ? OR c.email LIKE ? OR c.company LIKE ?)'); const l = `%${f.q}%`; args.push(l, l, l, l); }
  if (f.tag) {
    const tags = String(f.tag).split(',').map(Number).filter(Boolean);
    if (tags.length) { where.push(`c.id IN (SELECT contact_id FROM contact_tags WHERE tag_id IN (${tags.map(() => '?').join(',')}))`); args.push(...tags); }
  }
  if (f.blocked === '1') where.push('c.blocked = 1');
  return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

const SELECT = `SELECT c.*,
  (SELECT group_concat(t.id || ':' || t.name || ':' || t.color, '|') FROM contact_tags x JOIN tags t ON t.id = x.tag_id WHERE x.contact_id = c.id) tags_raw,
  (SELECT COUNT(*) FROM conversations v WHERE v.contact_id = c.id) conversations_count,
  (SELECT MAX(v.last_message_at) FROM conversations v WHERE v.contact_id = c.id) last_contact_at
  FROM contacts c`;

const shape = (row) => {
  row.tags = row.tags_raw ? row.tags_raw.split('|').map(s => { const [id, name, color] = s.split(':'); return { id: +id, name, color }; }) : [];
  delete row.tags_raw;
  return row;
};

r.get('/contacts', wrap((req, res) => {
  const { where, args } = contactQuery(req.query);
  const limit = Math.min(+req.query.limit || 100, 500);
  const offset = +req.query.offset || 0;
  const total = db.prepare(`SELECT COUNT(*) n FROM contacts c ${where}`).get(...args).n;
  const rows = db.prepare(`${SELECT} ${where} ORDER BY COALESCE(last_contact_at, c.created_at) DESC LIMIT ? OFFSET ?`).all(...args, limit, offset).map(shape);
  res.json({ total, rows });
}));

r.get('/contacts/export', requirePerm('contatos.exportar'), wrap((req, res) => {
  const { where, args } = contactQuery(req.query);
  const rows = db.prepare(`${SELECT} ${where} ORDER BY c.name`).all(...args).map(shape)
    .map(c => ({ ...c, etiquetas: c.tags.map(t => t.name).join(', ') }));
  audit(req.user.id, 'export', 'contacts', null, { count: rows.length });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="contatos.csv"');
  res.send(toCsv(rows, ['name', 'wa_id', 'email', 'company', 'etiquetas', 'created_at']));
}));

r.get('/contacts/:id', wrap((req, res) => {
  const c = db.prepare(`${SELECT} WHERE c.id = ?`).get(+req.params.id);
  if (!c) throw fail(404, 'contato não encontrado');
  shape(c);
  c.conversations = db.prepare(`SELECT v.id, v.status, v.created_at, v.last_message_preview, ch.name channel_name, u.name assignee_name
    FROM conversations v JOIN channels ch ON ch.id = v.channel_id LEFT JOIN users u ON u.id = v.assignee_id WHERE v.contact_id = ? ORDER BY v.id DESC`).all(c.id);
  c.deals = db.prepare(`SELECT d.id, d.title, d.value_cents, d.status, s.name stage_name FROM deals d JOIN stages s ON s.id = d.stage_id WHERE d.contact_id = ? ORDER BY d.id DESC`).all(c.id);
  c.followups = db.prepare('SELECT * FROM followups WHERE contact_id = ? ORDER BY done, due_at').all(c.id);
  res.json(c);
}));

r.post('/contacts', requirePerm('contatos.editar'), wrap((req, res) => {
  const waId = normalizePhone(req.body.wa_id);
  if (!waId) throw fail(400, 'telefone inválido');
  if (db.prepare('SELECT 1 FROM contacts WHERE wa_id = ?').get(waId)) throw fail(409, 'contato já existe');
  const id = db.prepare('INSERT INTO contacts (wa_id, name, email, company, notes) VALUES (?,?,?,?,?)')
    .run(waId, req.body.name || null, req.body.email || null, req.body.company || null, req.body.notes || null).lastInsertRowid;
  if (Array.isArray(req.body.tagIds)) req.body.tagIds.forEach(t => db.prepare('INSERT OR IGNORE INTO contact_tags VALUES (?,?)').run(id, +t));
  audit(req.user.id, 'create', 'contact', id);
  res.json({ id });
}));

r.put('/contacts/:id', requirePerm('contatos.editar'), wrap((req, res) => {
  const c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(+req.params.id);
  if (!c) throw fail(404, 'contato não encontrado');
  const b = req.body;
  db.prepare('UPDATE contacts SET name = ?, email = ?, company = ?, notes = ?, blocked = ? WHERE id = ?')
    .run(b.name ?? c.name, b.email ?? c.email, b.company ?? c.company, b.notes ?? c.notes, b.blocked != null ? (b.blocked ? 1 : 0) : c.blocked, c.id);
  if (Array.isArray(b.tagIds)) {
    db.prepare('DELETE FROM contact_tags WHERE contact_id = ?').run(c.id);
    b.tagIds.forEach(t => db.prepare('INSERT OR IGNORE INTO contact_tags VALUES (?,?)').run(c.id, +t));
  }
  audit(req.user.id, 'update', 'contact', c.id);
  res.json({ ok: true });
}));

// Importação: colunas aceitas — nome, telefone (ou whatsapp), email, empresa, etiquetas (separadas por |)
r.post('/contacts/import', requirePerm('contatos.editar'), mem.single('file'), wrap((req, res) => {
  if (!req.file) throw fail(400, 'envie um arquivo CSV');
  const rows = parseCsv(req.file.buffer.toString('utf8'));
  const extraTag = +req.body.tagId || null;
  let created = 0, updated = 0, invalid = 0;
  const tagByName = (name) => {
    const n = name.trim(); if (!n) return null;
    const t = db.prepare('SELECT id FROM tags WHERE name = ?').get(n);
    return t ? t.id : db.prepare('INSERT INTO tags (name) VALUES (?)').run(n).lastInsertRowid;
  };
  db.transaction(() => {
    for (const row of rows) {
      const waId = normalizePhone(row.telefone || row.whatsapp || row.phone || row.celular);
      if (!waId) { invalid++; continue; }
      const existing = db.prepare('SELECT id FROM contacts WHERE wa_id = ?').get(waId);
      let id;
      if (existing) {
        id = existing.id;
        db.prepare('UPDATE contacts SET name = COALESCE(NULLIF(?, \'\'), name), email = COALESCE(NULLIF(?, \'\'), email), company = COALESCE(NULLIF(?, \'\'), company) WHERE id = ?')
          .run(row.nome || row.name || '', row.email || '', row.empresa || row.company || '', id);
        updated++;
      } else {
        id = db.prepare('INSERT INTO contacts (wa_id, name, email, company) VALUES (?,?,?,?)')
          .run(waId, row.nome || row.name || null, row.email || null, row.empresa || row.company || null).lastInsertRowid;
        created++;
      }
      const tags = String(row.etiquetas || row.tags || '').split('|').map(tagByName).filter(Boolean);
      if (extraTag) tags.push(extraTag);
      tags.forEach(t => db.prepare('INSERT OR IGNORE INTO contact_tags VALUES (?,?)').run(id, t));
    }
  })();
  audit(req.user.id, 'import', 'contacts', null, { created, updated, invalid });
  res.json({ created, updated, invalid, total: rows.length });
}));

// Inicia conversa ativa com um contato (template se a janela de 24h estiver fechada).
r.post('/contacts/:id/start', wrap(async (req, res) => {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(+req.params.id);
  if (!contact) throw fail(404, 'contato não encontrado');
  const channel = db.prepare('SELECT * FROM channels WHERE id = ? AND active = 1').get(+req.body.channelId);
  if (!channel) throw fail(400, 'canal inválido');
  let c = svc.findActiveConversation(contact.id, channel.id);
  if (!c) {
    c = svc.openConversation(contact, channel, 'open');
    db.prepare('UPDATE conversations SET assignee_id = ? WHERE id = ?').run(req.user.id, c.id);
  }
  const conv = svc.getConversation(c.id);
  if (req.body.templateId || req.body.body) {
    await svc.sendMessage(conv, req.user, { body: req.body.body, templateId: req.body.templateId, params: req.body.params || [] });
  }
  res.json(svc.getConversation(c.id));
}));

module.exports = r;
