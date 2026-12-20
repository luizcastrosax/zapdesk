// Painel administrativo: usuários, equipes (setores), permissões, canais
// (números), etiquetas, respostas rápidas, templates e auditoria.
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, audit, PERMISSIONS } = require('../db');
const { requireAuth, requirePerm, publicUser } = require('../auth');
const svc = require('../services/conversations');
const { wrap, fail } = require('./util');

const r = express.Router();
r.use(requireAuth());

// ===== Leitura liberada para todos os logados (usada nos seletores) =====
r.get('/departments', wrap((req, res) => res.json(db.prepare('SELECT * FROM departments ORDER BY name').all())));
r.get('/tags', wrap((req, res) => res.json(db.prepare('SELECT * FROM tags ORDER BY name').all())));
r.get('/quick-replies', wrap((req, res) => res.json(db.prepare('SELECT * FROM quick_replies ORDER BY shortcut').all())));
r.get('/templates', wrap((req, res) => res.json(db.prepare('SELECT t.*, c.name channel_name FROM templates t LEFT JOIN channels c ON c.id = t.channel_id ORDER BY t.name').all())));
r.get('/channels', wrap((req, res) => {
  const rows = db.prepare('SELECT * FROM channels ORDER BY id').all();
  const full = req.user.role === 'admin';
  res.json(rows.map(c => ({ ...c, access_token: full && c.access_token ? '••••' + c.access_token.slice(-4) : undefined })));
}));
r.get('/users', wrap((req, res) => {
  res.json(db.prepare('SELECT * FROM users ORDER BY name').all().map(u => ({ ...publicUser(u), active: u.active })));
}));
r.get('/permissions', wrap((req, res) => res.json(PERMISSIONS)));

// Etiquetas podem ser criadas por qualquer atendente (agilidade no dia a dia).
r.post('/tags', wrap((req, res) => {
  if (!req.body.name) throw fail(400, 'nome obrigatório');
  const id = db.prepare('INSERT INTO tags (name, color) VALUES (?, ?)').run(req.body.name.trim(), req.body.color || '#8a6d3b').lastInsertRowid;
  res.json({ id });
}));

// ===== Daqui para baixo: só quem configura =====
r.use(requirePerm('admin.configurar'));

r.post('/users', wrap((req, res) => {
  const b = req.body;
  if (!b.name || !b.email || !b.password) throw fail(400, 'nome, e-mail e senha obrigatórios');
  if (!['admin', 'supervisor', 'agent'].includes(b.role)) throw fail(400, 'papel inválido');
  const id = db.prepare('INSERT INTO users (name, email, password_hash, role, max_concurrent) VALUES (?,?,?,?,?)')
    .run(b.name, b.email.toLowerCase(), bcrypt.hashSync(b.password, 10), b.role, +b.max_concurrent || 8).lastInsertRowid;
  saveLinks(id, b);
  audit(req.user.id, 'create', 'user', id, { email: b.email, role: b.role });
  res.json({ id });
}));

r.put('/users/:id', wrap((req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(+req.params.id);
  if (!u) throw fail(404, 'usuário não encontrado');
  const b = req.body;
  if (u.id === req.user.id && (b.role && b.role !== 'admin' || b.active === false)) throw fail(400, 'você não pode rebaixar ou desativar a si mesmo');
  db.prepare('UPDATE users SET name = ?, email = ?, role = ?, max_concurrent = ?, active = ? WHERE id = ?')
    .run(b.name ?? u.name, (b.email ?? u.email).toLowerCase(), b.role ?? u.role, +b.max_concurrent || u.max_concurrent,
      b.active != null ? (b.active ? 1 : 0) : u.active, u.id);
  if (b.password) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(b.password, 10), u.id);
  saveLinks(u.id, b);
  if (b.active === false) db.prepare("UPDATE conversations SET assignee_id = NULL, status = 'queued' WHERE assignee_id = ? AND status IN ('open','pending')").run(u.id);
  audit(req.user.id, 'update', 'user', u.id, { role: b.role, active: b.active });
  res.json({ ok: true });
}));

function saveLinks(userId, b) {
  if (Array.isArray(b.departments)) {
    db.prepare('DELETE FROM user_departments WHERE user_id = ?').run(userId);
    b.departments.forEach(d => db.prepare('INSERT OR IGNORE INTO user_departments VALUES (?,?)').run(userId, +d));
  }
  if (Array.isArray(b.permissions)) {
    db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(userId);
    b.permissions.filter(p => PERMISSIONS.includes(p)).forEach(p => db.prepare('INSERT OR IGNORE INTO user_permissions VALUES (?,?)').run(userId, p));
  }
}

r.post('/departments', wrap((req, res) => {
  if (!req.body.name) throw fail(400, 'nome obrigatório');
  res.json({ id: db.prepare('INSERT INTO departments (name, color) VALUES (?,?)').run(req.body.name, req.body.color || '#2f7d6d').lastInsertRowid });
}));
r.put('/departments/:id', wrap((req, res) => {
  db.prepare('UPDATE departments SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?').run(req.body.name, req.body.color, +req.params.id);
  res.json({ ok: true });
}));
r.delete('/departments/:id', wrap((req, res) => {
  db.prepare('DELETE FROM departments WHERE id = ?').run(+req.params.id);
  res.json({ ok: true });
}));

const CH_FIELDS = ['name', 'display_phone', 'phone_number_id', 'access_token', 'default_department_id', 'greeting', 'away_message', 'business_hours', 'auto_assign', 'active'];
function channelPayload(b, current = {}) {
  const out = {};
  for (const f of CH_FIELDS) {
    let v = b[f] !== undefined ? b[f] : current[f];
    if (f === 'access_token' && typeof b[f] === 'string' && b[f].startsWith('••••')) v = current[f]; // não sobrescreve com a máscara
    if (f === 'business_hours' && v && typeof v === 'object') v = JSON.stringify(v);
    if (f === 'auto_assign' || f === 'active') v = v === undefined ? 1 : v ? 1 : 0;
    out[f] = v === '' ? null : v ?? null;
  }
  return out;
}
r.post('/channels', wrap((req, res) => {
  if (!req.body.name || !req.body.display_phone) throw fail(400, 'nome e telefone obrigatórios');
  const p = channelPayload(req.body);
  const id = db.prepare(`INSERT INTO channels (${CH_FIELDS.join(',')}) VALUES (${CH_FIELDS.map(f => '@' + f).join(',')})`).run(p).lastInsertRowid;
  audit(req.user.id, 'create', 'channel', id);
  res.json({ id });
}));
r.put('/channels/:id', wrap((req, res) => {
  const cur = db.prepare('SELECT * FROM channels WHERE id = ?').get(+req.params.id);
  if (!cur) throw fail(404, 'canal não encontrado');
  const p = channelPayload(req.body, cur);
  db.prepare(`UPDATE channels SET ${CH_FIELDS.map(f => `${f} = @${f}`).join(', ')} WHERE id = @id`).run({ ...p, id: cur.id });
  audit(req.user.id, 'update', 'channel', cur.id);
  res.json({ ok: true });
}));

r.put('/tags/:id', wrap((req, res) => {
  db.prepare('UPDATE tags SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?').run(req.body.name, req.body.color, +req.params.id);
  res.json({ ok: true });
}));
r.delete('/tags/:id', wrap((req, res) => { db.prepare('DELETE FROM tags WHERE id = ?').run(+req.params.id); res.json({ ok: true }); }));

r.post('/quick-replies', wrap((req, res) => {
  let s = String(req.body.shortcut || '').trim();
  if (!s || !req.body.body) throw fail(400, 'atalho e texto obrigatórios');
  if (!s.startsWith('/')) s = '/' + s;
  res.json({ id: db.prepare('INSERT INTO quick_replies (shortcut, body) VALUES (?,?)').run(s, req.body.body).lastInsertRowid });
}));
r.put('/quick-replies/:id', wrap((req, res) => {
  db.prepare('UPDATE quick_replies SET shortcut = COALESCE(?, shortcut), body = COALESCE(?, body) WHERE id = ?').run(req.body.shortcut, req.body.body, +req.params.id);
  res.json({ ok: true });
}));
r.delete('/quick-replies/:id', wrap((req, res) => { db.prepare('DELETE FROM quick_replies WHERE id = ?').run(+req.params.id); res.json({ ok: true }); }));

r.post('/templates', wrap((req, res) => {
  const b = req.body;
  if (!b.name || !b.preview) throw fail(400, 'nome e texto obrigatórios');
  const count = new Set((b.preview.match(/\{\{\d+\}\}/g) || [])).size;
  res.json({ id: db.prepare('INSERT INTO templates (channel_id, name, language, preview, params_count) VALUES (?,?,?,?,?)')
    .run(b.channel_id || null, b.name, b.language || 'pt_BR', b.preview, count).lastInsertRowid });
}));
r.delete('/templates/:id', wrap((req, res) => { db.prepare('DELETE FROM templates WHERE id = ?').run(+req.params.id); res.json({ ok: true }); }));

r.get('/audit', wrap((req, res) => {
  res.json(db.prepare(`SELECT a.*, u.name user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`).all());
}));

r.post('/queue/redistribute', wrap((req, res) => { svc.drainQueue(); res.json({ ok: true }); }));

module.exports = r;
