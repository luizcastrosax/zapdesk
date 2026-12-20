// Campanhas de disparo: público por etiquetas e/ou arquivo CSV, sempre via
// template aprovado (exigência da Meta para mensagem ativa), com histórico.
const express = require('express');
const multer = require('multer');
const { db, audit } = require('../db');
const { requireAuth, requirePerm } = require('../auth');
const { wrap, fail, parseCsv, normalizePhone } = require('./util');

const r = express.Router();
r.use(requireAuth(), requirePerm('campanhas.gerenciar'));
const mem = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const STATS = `(SELECT COUNT(*) FROM campaign_recipients x WHERE x.campaign_id = k.id) total,
  (SELECT COUNT(*) FROM campaign_recipients x WHERE x.campaign_id = k.id AND x.status = 'pending') pending,
  (SELECT COUNT(*) FROM campaign_recipients x WHERE x.campaign_id = k.id AND x.status IN ('sent','delivered','read')) sent,
  (SELECT COUNT(*) FROM campaign_recipients x WHERE x.campaign_id = k.id AND x.status IN ('delivered','read')) delivered,
  (SELECT COUNT(*) FROM campaign_recipients x WHERE x.campaign_id = k.id AND x.status = 'read') read,
  (SELECT COUNT(*) FROM campaign_recipients x WHERE x.campaign_id = k.id AND x.status IN ('failed','skipped')) failed,
  (SELECT COUNT(DISTINCT x.contact_id) FROM campaign_recipients x JOIN conversations v ON v.contact_id = x.contact_id
     JOIN messages m ON m.conversation_id = v.id AND m.direction = 'in' AND m.created_at >= x.sent_at
     WHERE x.campaign_id = k.id AND x.sent_at IS NOT NULL) replied`;

r.get('/campaigns', wrap((req, res) => {
  res.json(db.prepare(`SELECT k.*, ch.name channel_name, t.name template_name, u.name author_name, ${STATS}
    FROM campaigns k JOIN channels ch ON ch.id = k.channel_id LEFT JOIN templates t ON t.id = k.template_id
    LEFT JOIN users u ON u.id = k.created_by ORDER BY k.id DESC`).all());
}));

r.get('/campaigns/:id', wrap((req, res) => {
  const k = db.prepare(`SELECT k.*, ch.name channel_name, t.name template_name, t.preview, ${STATS}
    FROM campaigns k JOIN channels ch ON ch.id = k.channel_id LEFT JOIN templates t ON t.id = k.template_id WHERE k.id = ?`).get(+req.params.id);
  if (!k) throw fail(404, 'campanha não encontrada');
  k.recipients = db.prepare(`SELECT r.*, c.name, c.wa_id FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
    WHERE r.campaign_id = ? ORDER BY r.id LIMIT 2000`).all(k.id);
  res.json(k);
}));

// Pré-visualização do público antes de criar.
r.post('/campaigns/audience', wrap((req, res) => {
  const tags = (req.body.tagIds || []).map(Number).filter(Boolean);
  if (!tags.length) return res.json({ count: 0 });
  const n = db.prepare(`SELECT COUNT(DISTINCT c.id) n FROM contacts c JOIN contact_tags x ON x.contact_id = c.id
    WHERE c.blocked = 0 AND x.tag_id IN (${tags.map(() => '?').join(',')})`).get(...tags).n;
  res.json({ count: n });
}));

// Criação: multipart (campos + arquivo CSV opcional).
r.post('/campaigns', mem.single('file'), wrap((req, res) => {
  const b = req.body;
  const tagIds = (Array.isArray(b.tagIds) ? b.tagIds : String(b.tagIds || '').split(',')).map(Number).filter(Boolean);
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(+b.channelId);
  const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(+b.templateId);
  if (!b.name || !channel || !tpl) throw fail(400, 'nome, canal e template são obrigatórios');
  const params = b.params ? JSON.parse(b.params) : [];
  if (params.length < tpl.params_count) throw fail(400, `o template exige ${tpl.params_count} variável(is)`);

  const contactIds = new Set();
  if (tagIds.length) {
    db.prepare(`SELECT DISTINCT c.id FROM contacts c JOIN contact_tags x ON x.contact_id = c.id
      WHERE c.blocked = 0 AND x.tag_id IN (${tagIds.map(() => '?').join(',')})`).all(...tagIds).forEach(r => contactIds.add(r.id));
  }
  let imported = 0, invalid = 0;
  if (req.file) {
    for (const row of parseCsv(req.file.buffer.toString('utf8'))) {
      const waId = normalizePhone(row.telefone || row.whatsapp || row.phone || row.celular);
      if (!waId) { invalid++; continue; }
      let c = db.prepare('SELECT id FROM contacts WHERE wa_id = ?').get(waId);
      if (!c) c = { id: db.prepare('INSERT INTO contacts (wa_id, name) VALUES (?, ?)').run(waId, row.nome || row.name || null).lastInsertRowid };
      contactIds.add(c.id);
      imported++;
    }
  }
  if (!contactIds.size) throw fail(400, 'público vazio: escolha etiquetas ou envie um CSV');

  const scheduled = b.scheduledAt ? new Date(b.scheduledAt) : null;
  const status = b.startNow === 'true' ? 'running' : scheduled && !isNaN(scheduled) ? 'scheduled' : 'draft';
  const id = db.transaction(() => {
    const cid = db.prepare(`INSERT INTO campaigns (name, channel_id, template_id, params, status, scheduled_at, rate_per_min, created_by, started_at)
      VALUES (?,?,?,?,?,?,?,?, ${status === 'running' ? "datetime('now')" : 'NULL'})`).run(
      b.name, channel.id, tpl.id, JSON.stringify(params), status,
      scheduled && !isNaN(scheduled) ? scheduled.toISOString().slice(0, 19).replace('T', ' ') : null,
      Math.max(1, Math.min(600, +b.ratePerMin || 30)), req.user.id).lastInsertRowid;
    const ins = db.prepare('INSERT OR IGNORE INTO campaign_recipients (campaign_id, contact_id) VALUES (?, ?)');
    contactIds.forEach(c => ins.run(cid, c));
    return cid;
  })();
  audit(req.user.id, 'create', 'campaign', id, { recipients: contactIds.size, imported, invalid });
  res.json({ id, recipients: contactIds.size, imported, invalid, status });
}));

r.post('/campaigns/:id/:action', wrap((req, res) => {
  if (!['start', 'pause', 'cancel'].includes(req.params.action)) throw fail(404, 'ação inválida');
  const k = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(+req.params.id);
  if (!k) throw fail(404, 'campanha não encontrada');
  const map = {
    start: [['draft', 'paused', 'scheduled'], 'running'],
    pause: [['running', 'scheduled'], 'paused'],
    cancel: [['draft', 'paused', 'scheduled', 'running'], 'canceled'],
  };
  const [from, to] = map[req.params.action];
  if (!from.includes(k.status)) throw fail(409, `não é possível ${req.params.action} uma campanha "${k.status}"`);
  db.prepare(`UPDATE campaigns SET status = ?, started_at = COALESCE(started_at, ${to === 'running' ? "datetime('now')" : 'NULL'}) WHERE id = ?`).run(to, k.id);
  if (to === 'canceled') db.prepare("UPDATE campaign_recipients SET status = 'skipped', error = 'cancelada' WHERE campaign_id = ? AND status = 'pending'").run(k.id);
  audit(req.user.id, req.params.action, 'campaign', k.id);
  res.json({ ok: true, status: to });
}));

module.exports = r;
