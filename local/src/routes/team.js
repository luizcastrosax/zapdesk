// Chat interno da equipe: sala geral e mensagens diretas, em tempo real.
// Permite citar um atendimento (#ID) para discutir o caso sem sair do sistema.
const express = require('express');
const { db } = require('../db');
const { requireAuth } = require('../auth');
const rt = require('../realtime');
const { wrap, fail } = require('./util');

const r = express.Router();
r.use(requireAuth());

function roomFor(user, target) {
  if (target === 'geral') return 'geral';
  const other = +String(target).replace('dm:', '');
  if (!other || other === user.id) throw fail(400, 'sala inválida');
  const [a, b] = [user.id, other].sort((x, y) => x - y);
  return `dm:${a}:${b}`;
}

function canRead(user, room) {
  if (room === 'geral') return true;
  const [, a, b] = room.split(':').map(Number);
  return user.id === a || user.id === b;
}

r.get('/team/users', wrap((req, res) => {
  const users = db.prepare('SELECT id, name, role, status FROM users WHERE active = 1 ORDER BY name').all();
  res.json(users.filter(u => u.id !== req.user.id));
}));

r.get('/team/messages', wrap((req, res) => {
  const room = roomFor(req.user, req.query.room || 'geral');
  if (!canRead(req.user, room)) throw fail(403, 'sem acesso');
  res.json(db.prepare(`SELECT m.*, u.name user_name FROM team_messages m JOIN users u ON u.id = m.user_id
    WHERE m.room = ? ORDER BY m.id DESC LIMIT 200`).all(room).reverse());
}));

r.post('/team/messages', wrap((req, res) => {
  const room = roomFor(req.user, req.body.room || 'geral');
  const body = String(req.body.body || '').trim();
  if (!body) throw fail(400, 'mensagem vazia');
  const ref = body.match(/#(\d+)/);
  const convRef = ref && db.prepare('SELECT id FROM conversations WHERE id = ?').get(+ref[1]) ? +ref[1] : null;
  const id = db.prepare('INSERT INTO team_messages (room, user_id, body, conversation_ref) VALUES (?,?,?,?)')
    .run(room, req.user.id, body, convRef).lastInsertRowid;
  const msg = db.prepare('SELECT m.*, u.name user_name FROM team_messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?').get(id);
  if (room === 'geral') rt.io?.emit('team:message', msg);
  else {
    const [, a, b] = room.split(':');
    rt.io?.to([`user:${a}`, `user:${b}`]).emit('team:message', msg);
  }
  res.json(msg);
}));

module.exports = r;
