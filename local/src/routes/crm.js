// CRM: funis, etapas, oportunidades, linha do tempo da negociação e follow-ups.
const express = require('express');
const { db, audit } = require('../db');
const { requireAuth, requirePerm, hasPerm } = require('../auth');
const rt = require('../realtime');
const { wrap, fail } = require('./util');

const r = express.Router();
r.use(requireAuth(), requirePerm('crm.usar'));

const DEAL_SELECT = `SELECT d.*, s.name stage_name, s.kind stage_kind, s.probability, c.name contact_name, c.wa_id, u.name owner_name,
  (SELECT MIN(f.due_at) FROM followups f WHERE f.deal_id = d.id AND f.done = 0) next_followup,
  (SELECT MAX(e.created_at) FROM deal_events e WHERE e.deal_id = d.id) last_activity
  FROM deals d JOIN stages s ON s.id = d.stage_id LEFT JOIN contacts c ON c.id = d.contact_id LEFT JOIN users u ON u.id = d.owner_id`;

function event(dealId, userId, kind, body) {
  db.prepare('INSERT INTO deal_events (deal_id, user_id, kind, body) VALUES (?,?,?,?)').run(dealId, userId, kind, body);
  db.prepare("UPDATE deals SET updated_at = datetime('now') WHERE id = ?").run(dealId);
}

function loadDeal(req) {
  const d = db.prepare(`${DEAL_SELECT} WHERE d.id = ?`).get(+req.params.id);
  if (!d) throw fail(404, 'oportunidade não encontrada');
  if (!hasPerm(req.user, 'crm.ver_todos') && d.owner_id && d.owner_id !== req.user.id) throw fail(403, 'oportunidade de outro vendedor');
  return d;
}

const brl = (cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// ===== Funis =====
r.get('/pipelines', wrap((req, res) => {
  const ps = db.prepare('SELECT * FROM pipelines ORDER BY id').all();
  ps.forEach(p => { p.stages = db.prepare('SELECT * FROM stages WHERE pipeline_id = ? ORDER BY position').all(p.id); });
  res.json(ps);
}));

r.post('/pipelines', requirePerm('admin.configurar'), wrap((req, res) => {
  const { name, stages = [] } = req.body;
  if (!name) throw fail(400, 'nome obrigatório');
  const id = db.transaction(() => {
    const pid = db.prepare('INSERT INTO pipelines (name) VALUES (?)').run(name).lastInsertRowid;
    const list = stages.length ? stages : [
      { name: 'Novo', probability: 10 }, { name: 'Em andamento', probability: 50 },
      { name: 'Ganho', probability: 100, kind: 'won' }, { name: 'Perdido', probability: 0, kind: 'lost' }];
    list.forEach((s, i) => db.prepare('INSERT INTO stages (pipeline_id, name, position, probability, kind) VALUES (?,?,?,?,?)')
      .run(pid, s.name, i + 1, s.probability || 0, s.kind || 'open'));
    return pid;
  })();
  res.json({ id });
}));

r.put('/stages/:id', requirePerm('admin.configurar'), wrap((req, res) => {
  const s = db.prepare('SELECT * FROM stages WHERE id = ?').get(+req.params.id);
  if (!s) throw fail(404, 'etapa não encontrada');
  db.prepare('UPDATE stages SET name = ?, probability = ?, position = ? WHERE id = ?')
    .run(req.body.name ?? s.name, req.body.probability ?? s.probability, req.body.position ?? s.position, s.id);
  res.json({ ok: true });
}));

r.post('/pipelines/:id/stages', requirePerm('admin.configurar'), wrap((req, res) => {
  const pos = db.prepare("SELECT COALESCE(MAX(position),0)+1 p FROM stages WHERE pipeline_id = ? AND kind = 'open'").get(+req.params.id).p;
  db.prepare("UPDATE stages SET position = position + 1 WHERE pipeline_id = ? AND position >= ?").run(+req.params.id, pos);
  const id = db.prepare("INSERT INTO stages (pipeline_id, name, position, probability) VALUES (?,?,?,?)")
    .run(+req.params.id, req.body.name || 'Nova etapa', pos, +req.body.probability || 0).lastInsertRowid;
  res.json({ id });
}));

// ===== Oportunidades =====
r.get('/deals', wrap((req, res) => {
  const where = ['d.pipeline_id = ?'];
  const args = [+req.query.pipeline || db.prepare('SELECT MIN(id) id FROM pipelines').get().id];
  if (!hasPerm(req.user, 'crm.ver_todos')) { where.push('(d.owner_id = ? OR d.owner_id IS NULL)'); args.push(req.user.id); }
  else if (req.query.owner) { where.push('d.owner_id = ?'); args.push(+req.query.owner); }
  if (req.query.q) { where.push('(d.title LIKE ? OR c.name LIKE ?)'); args.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  if (req.query.status) { where.push('d.status = ?'); args.push(req.query.status); }
  res.json(db.prepare(`${DEAL_SELECT} WHERE ${where.join(' AND ')} ORDER BY d.updated_at DESC`).all(...args));
}));

r.get('/deals/:id', wrap((req, res) => {
  const d = loadDeal(req);
  d.events = db.prepare(`SELECT e.*, u.name user_name FROM deal_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.deal_id = ? ORDER BY e.id DESC`).all(d.id);
  d.followups = db.prepare(`SELECT f.*, u.name owner_name FROM followups f LEFT JOIN users u ON u.id = f.owner_id WHERE f.deal_id = ? ORDER BY f.done, f.due_at`).all(d.id);
  res.json(d);
}));

r.post('/deals', wrap((req, res) => {
  const b = req.body;
  if (!b.title) throw fail(400, 'título obrigatório');
  const pipelineId = +b.pipelineId || db.prepare('SELECT MIN(id) id FROM pipelines').get().id;
  const stage = b.stageId
    ? db.prepare('SELECT * FROM stages WHERE id = ? AND pipeline_id = ?').get(+b.stageId, pipelineId)
    : db.prepare("SELECT * FROM stages WHERE pipeline_id = ? AND kind = 'open' ORDER BY position LIMIT 1").get(pipelineId);
  if (!stage) throw fail(400, 'etapa inválida');
  const id = db.prepare(`INSERT INTO deals (title, contact_id, pipeline_id, stage_id, owner_id, value_cents, expected_close)
    VALUES (?,?,?,?,?,?,?)`).run(b.title, b.contactId || null, pipelineId, stage.id, b.ownerId || req.user.id,
    Math.round((+b.value || 0) * 100), b.expectedClose || null).lastInsertRowid;
  event(id, req.user.id, 'status', `Oportunidade criada em "${stage.name}"`);
  audit(req.user.id, 'create', 'deal', id);
  rt.io?.emit('deal:update', { id });
  res.json({ id });
}));

r.put('/deals/:id', wrap((req, res) => {
  const d = loadDeal(req);
  const b = req.body;
  const value = b.value != null ? Math.round(+b.value * 100) : d.value_cents;
  if (value !== d.value_cents) event(d.id, req.user.id, 'value', `Valor alterado de ${brl(d.value_cents)} para ${brl(value)}`);
  db.prepare(`UPDATE deals SET title = ?, contact_id = ?, owner_id = ?, value_cents = ?, expected_close = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(b.title ?? d.title, b.contactId !== undefined ? b.contactId : d.contact_id, b.ownerId ?? d.owner_id, value,
      b.expectedClose !== undefined ? b.expectedClose : d.expected_close, d.id);
  rt.io?.emit('deal:update', { id: d.id });
  res.json({ ok: true });
}));

// Mover no funil (arrastar no kanban). Etapa ganho/perdido fecha a negociação.
r.post('/deals/:id/move', wrap((req, res) => {
  const d = loadDeal(req);
  const st = db.prepare('SELECT * FROM stages WHERE id = ? AND pipeline_id = ?').get(+req.body.stageId, d.pipeline_id);
  if (!st) throw fail(400, 'etapa inválida');
  if (st.id === d.stage_id) return res.json({ ok: true });
  const status = st.kind === 'open' ? 'open' : st.kind;
  if (status === 'lost' && !req.body.lostReason && !d.lost_reason) throw fail(422, 'informe o motivo da perda');
  db.prepare(`UPDATE deals SET stage_id = ?, status = ?, closed_at = ${status === 'open' ? 'NULL' : "datetime('now')"},
    lost_reason = COALESCE(?, lost_reason), updated_at = datetime('now') WHERE id = ?`).run(st.id, status, req.body.lostReason || null, d.id);
  event(d.id, req.user.id, 'stage', `Movida de "${d.stage_name}" para "${st.name}"${req.body.lostReason ? ` — motivo: ${req.body.lostReason}` : ''}`);
  audit(req.user.id, 'move', 'deal', d.id, { from: d.stage_id, to: st.id });
  rt.io?.emit('deal:update', { id: d.id });
  res.json({ ok: true });
}));

r.post('/deals/:id/events', wrap((req, res) => {
  const d = loadDeal(req);
  const kind = ['note', 'call', 'meeting', 'email'].includes(req.body.kind) ? req.body.kind : 'note';
  if (!req.body.body) throw fail(400, 'descrição obrigatória');
  event(d.id, req.user.id, kind, req.body.body);
  res.json({ ok: true });
}));

r.delete('/deals/:id', wrap((req, res) => {
  const d = loadDeal(req);
  if (!hasPerm(req.user, 'crm.ver_todos')) throw fail(403, 'apenas gestores excluem');
  db.prepare('DELETE FROM deals WHERE id = ?').run(d.id);
  audit(req.user.id, 'delete', 'deal', d.id, { title: d.title });
  res.json({ ok: true });
}));

// ===== Follow-ups =====
r.get('/followups', wrap((req, res) => {
  const all = hasPerm(req.user, 'crm.ver_todos') && req.query.all === '1';
  const where = [all ? '1=1' : 'f.owner_id = ?'];
  const args = all ? [] : [req.user.id];
  if (req.query.done !== '1') where.push('f.done = 0');
  res.json(db.prepare(`SELECT f.*, c.name contact_name, c.wa_id, d.title deal_title, u.name owner_name
    FROM followups f LEFT JOIN contacts c ON c.id = f.contact_id LEFT JOIN deals d ON d.id = f.deal_id LEFT JOIN users u ON u.id = f.owner_id
    WHERE ${where.join(' AND ')} ORDER BY f.done, f.due_at LIMIT 300`).all(...args));
}));

r.post('/followups', wrap((req, res) => {
  const b = req.body;
  const due = new Date(b.dueAt);
  if (!b.title || isNaN(due)) throw fail(400, 'título e data obrigatórios');
  let contactId = b.contactId || null;
  if (b.dealId && !contactId) contactId = db.prepare('SELECT contact_id FROM deals WHERE id = ?').get(+b.dealId)?.contact_id || null;
  const id = db.prepare('INSERT INTO followups (title, due_at, contact_id, deal_id, owner_id) VALUES (?,?,?,?,?)')
    .run(b.title, due.toISOString().slice(0, 19).replace('T', ' '), contactId, b.dealId || null, b.ownerId || req.user.id).lastInsertRowid;
  if (b.dealId) event(+b.dealId, req.user.id, 'note', `Follow-up agendado: ${b.title}`);
  res.json({ id });
}));

r.post('/followups/:id/done', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM followups WHERE id = ?').get(+req.params.id);
  if (!f) throw fail(404, 'não encontrado');
  db.prepare('UPDATE followups SET done = ? WHERE id = ?').run(req.body.done === false ? 0 : 1, f.id);
  if (f.deal_id && req.body.done !== false) event(f.deal_id, req.user.id, 'note', `Follow-up concluído: ${f.title}`);
  res.json({ ok: true });
}));

module.exports = r;
