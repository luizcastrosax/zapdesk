// Tempo real via Socket.IO. Cada usuário entra na sala "user:<id>";
// gestores também entram em "managers". Eventos de conversa vão para
// quem tem direito de vê-la.
const { Server } = require('socket.io');
const { verifyToken, isManager } = require('./auth');
const { db } = require('./db');

let io;

function init(server) {
  io = new Server(server, { cors: { origin: '*' } });
  io.use((socket, next) => {
    try {
      socket.user = verifyToken(socket.handshake.auth?.token);
      next();
    } catch {
      next(new Error('não autenticado'));
    }
  });
  io.on('connection', (socket) => {
    const u = socket.user;
    socket.join(`user:${u.id}`);
    if (isManager(u)) socket.join('managers');
    const deps = db.prepare('SELECT department_id FROM user_departments WHERE user_id = ?').all(u.id);
    deps.forEach(d => socket.join(`dep:${d.department_id}`));

    setPresence(u.id, 'online');
    socket.on('presence', (status) => {
      if (['online', 'away', 'offline'].includes(status)) setPresence(u.id, status);
    });
    socket.on('typing', ({ conversationId }) => {
      socket.to('managers').emit('typing', { conversationId, userId: u.id, name: u.name });
    });
    socket.on('disconnect', async () => {
      const still = (await io.in(`user:${u.id}`).fetchSockets()).length;
      if (!still) setPresence(u.id, 'offline');
    });
  });
  return io;
}

function setPresence(userId, status) {
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, userId);
  io && io.emit('presence', { userId, status });
}

// Publica uma atualização de conversa para os interessados.
function emitConversation(conv, event = 'conversation:update', extra = {}) {
  if (!io || !conv) return;
  const rooms = ['managers'];
  if (conv.department_id) rooms.push(`dep:${conv.department_id}`);
  if (conv.assignee_id) rooms.push(`user:${conv.assignee_id}`);
  io.to(rooms).emit(event, { conversation: conv, ...extra });
}

module.exports = { init, emitConversation, get io() { return io; } };
