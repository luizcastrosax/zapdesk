// Autenticação por JWT e controle de acesso por papel.
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { db } = require('./db');

const ROLE_LEVEL = { agent: 1, supervisor: 2, admin: 3 };

function sign(user) {
  return jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '12h' });
}

function verifyToken(token) {
  const payload = jwt.verify(token, config.jwtSecret);
  const user = db.prepare('SELECT id, name, email, role, status, active FROM users WHERE id = ?').get(payload.sub);
  if (!user || !user.active) throw new Error('usuário inativo');
  return user;
}

function login(email, password) {
  const user = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(String(email || '').toLowerCase());
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) return null;
  return { token: sign(user), user: publicUser(user) };
}

function publicUser(u) {
  const deps = db.prepare('SELECT department_id FROM user_departments WHERE user_id = ?').all(u.id).map(r => r.department_id);
  return { id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, max_concurrent: u.max_concurrent, departments: deps, permissions: permissionsOf(u) };
}

// Middleware: exige login e, opcionalmente, papel mínimo.
function requireAuth(minRole = 'agent') {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'não autenticado' });
    try {
      req.user = verifyToken(token);
    } catch {
      return res.status(401).json({ error: 'sessão inválida' });
    }
    if (ROLE_LEVEL[req.user.role] < ROLE_LEVEL[minRole]) return res.status(403).json({ error: 'sem permissão' });
    next();
  };
}

function isManager(user) {
  return ROLE_LEVEL[user.role] >= ROLE_LEVEL.supervisor;
}

// Admin: tudo. Supervisor: tudo menos configuração do sistema.
// Atendente: só o que for concedido explicitamente.
function permissionsOf(user) {
  const { PERMISSIONS } = require('./db');
  if (user.role === 'admin') return [...PERMISSIONS];
  const explicit = db.prepare('SELECT permission FROM user_permissions WHERE user_id = ?').all(user.id).map(r => r.permission);
  if (user.role === 'supervisor') return [...new Set([...PERMISSIONS.filter(p => p !== 'admin.configurar'), ...explicit])];
  return explicit;
}

function hasPerm(user, perm) {
  return permissionsOf(user).includes(perm);
}

function requirePerm(perm) {
  return (req, res, next) => (hasPerm(req.user, perm) ? next() : res.status(403).json({ error: `sem permissão: ${perm}` }));
}

module.exports = { login, requireAuth, requirePerm, verifyToken, publicUser, isManager, hasPerm, permissionsOf };
