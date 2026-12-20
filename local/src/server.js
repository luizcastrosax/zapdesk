// Ponto de entrada: HTTP + tempo real + agendador.
const http = require('http');
const path = require('path');
const express = require('express');
const config = require('./config');
const { db } = require('./db');
const auth = require('./auth');
const realtime = require('./realtime');
const scheduler = require('./services/scheduler');
const svc = require('./services/conversations');
const { wrap, fail } = require('./routes/util');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Webhook primeiro: precisa do corpo bruto para validar a assinatura da Meta.
app.use(require('./routes/webhook'));
app.use(express.json({ limit: '2mb' }));

// Limite simples de tentativas de login por IP (proteção contra força bruta).
const attempts = new Map();
app.post('/api/auth/login', wrap((req, res) => {
  const key = req.ip;
  const a = attempts.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60_000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) throw fail(429, 'muitas tentativas; aguarde 15 minutos');
  const result = auth.login(req.body.email, req.body.password);
  if (!result) { a.n++; attempts.set(key, a); throw fail(401, 'e-mail ou senha inválidos'); }
  attempts.delete(key);
  res.json(result);
}));

app.get('/api/auth/me', auth.requireAuth(), wrap((req, res) => {
  res.json(auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)));
}));

app.post('/api/auth/status', auth.requireAuth(), wrap((req, res) => {
  const s = req.body.status;
  if (!['online', 'away', 'offline'].includes(s)) throw fail(400, 'status inválido');
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(s, req.user.id);
  realtime.io?.emit('presence', { userId: req.user.id, status: s });
  if (s === 'online') svc.drainQueue(); // ficou disponível: puxa a fila
  res.json({ ok: true });
}));

app.use('/api', require('./routes/inbox'));
app.use('/api', require('./routes/contacts'));
app.use('/api', require('./routes/crm'));
app.use('/api', require('./routes/campaigns'));
app.use('/api', require('./routes/team'));
app.use('/api', require('./routes/reports'));
app.use('/api', require('./routes/admin'));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

app.use('/uploads', express.static(config.uploadDir, { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/api', (req, res) => res.status(404).json({ error: 'rota não encontrada' }));
app.use((req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

const server = http.createServer(app);
realtime.init(server);
scheduler.start();

// Ao reiniciar, ninguém está conectado ainda.
db.prepare("UPDATE users SET status = 'offline'").run();

server.listen(config.port, () => {
  console.log(`ZapDesk rodando em http://localhost:${config.port}`);
  if (config.jwtSecret.startsWith('troque')) console.warn('⚠ Defina JWT_SECRET no .env antes de usar em produção.');
});

module.exports = { app, server };
