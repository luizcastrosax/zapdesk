// Chat interno da equipe: sala geral + conversas diretas. Cite um ticket com #número.
Z.views.team = (() => {
  const { esc } = Z;
  const S = { room: 'geral', users: [], msgs: [], unread: {} };
  let root, offs = [];

  function mount(r, params) {
    root = r;
    if (params.id) S.room = 'dm:' + params.id;
    root.innerHTML = `<div class="team"><nav class="rooms" id="rooms" aria-label="Salas"></nav>
      <section class="chat"><div class="chathead"><div class="who"><b id="title"></b><span class="muted small">Digite #número para citar um atendimento</span></div></div>
        <div class="msgs" id="msgs"></div>
        <div class="composer"><div class="row"><textarea id="txt" rows="1" placeholder="Mensagem para a equipe" aria-label="Mensagem"></textarea><button class="btn primary" id="send">Enviar</button></div></div>
      </section></div>`;
    const txt = Z.$('#txt', root);
    txt.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
    Z.$('#send', root).onclick = send;
    offs = [Z.on('team:message', onMsg), Z.on('presence', ({ userId, status }) => { const u = S.users.find(x => x.id === userId); if (u) { u.status = status; rooms(); } })];
    S.unread[S.room] = 0;
    init();
  }

  async function init() { S.users = await Z.api('/team/users'); rooms(); open(S.room); }

  function rooms() {
    const nav = Z.$('#rooms', root); if (!nav) return;
    const item = (key, label, extra = '') => `<button data-room="${key}" class="${S.room === key ? 'on' : ''}">${extra}<span>${esc(label)}</span>${S.unread[key] ? `<span class="badge">${S.unread[key]}</span>` : ''}</button>`;
    nav.innerHTML = item('geral', '# Geral') + S.users.map(u => item('dm:' + u.id, u.name, `<span class="dot ${u.status}"></span>`)).join('');
    Z.$$('[data-room]', nav).forEach(b => b.onclick = () => open(b.dataset.room));
  }

  async function open(room) {
    S.room = room; S.unread[room] = 0; rooms(); updateBadge();
    const u = S.users.find(x => 'dm:' + x.id === room);
    Z.$('#title', root).textContent = room === 'geral' ? 'Geral — toda a equipe' : u?.name || '';
    S.msgs = await Z.api('/team/messages?room=' + encodeURIComponent(room)).catch(() => []);
    render();
    Z.$('#txt', root).focus();
  }

  function render() {
    const box = Z.$('#msgs', root);
    box.innerHTML = S.msgs.map(m => `<div class="msg ${m.user_id === Z.me.id ? 'out' : ''}">
      ${m.user_id !== Z.me.id ? `<div class="author">${esc(m.user_name)}</div>` : ''}<span class="txt">${esc(m.body).replace(/#(\d+)/g, '<a href="#/inbox/$1">#$1</a>')}</span>
      <div class="foot"><span>${Z.fmtDateTime(m.created_at)}</span></div></div>`).join('') || '<div class="empty" style="margin:auto"><strong>Nenhuma mensagem ainda</strong>Comece a conversa.</div>';
    box.scrollTop = box.scrollHeight;
  }

  const send = Z.guard(async () => {
    const txt = Z.$('#txt', root); const body = txt.value.trim(); if (!body) return;
    txt.value = '';
    const m = await Z.api('/team/messages', { body: { room: S.room, body } });
    if (!S.msgs.some(x => x.id === m.id)) { S.msgs.push(m); render(); }
  });

  function roomKeyOf(m) {
    if (m.room === 'geral') return 'geral';
    const [, a, b] = m.room.split(':').map(Number);
    return 'dm:' + (a === Z.me.id ? b : a);
  }

  function onMsg(m) {
    const key = roomKeyOf(m);
    if (key === S.room) { if (!S.msgs.some(x => x.id === m.id)) { S.msgs.push(m); render(); } }
    else if (m.user_id !== Z.me.id) { S.unread[key] = (S.unread[key] || 0) + 1; rooms(); updateBadge(); }
  }

  function updateBadge() { Z.app?.setBadge('equipe', Object.values(S.unread).reduce((a, b) => a + b, 0)); }

  // Contador global quando a tela não está aberta.
  Z.on('team:message', (m) => {
    if (root?.isConnected || m.user_id === Z.me?.id) return;
    const key = roomKeyOf(m); S.unread[key] = (S.unread[key] || 0) + 1; updateBadge();
    Z.toast(`${m.user_name}: ${m.body.slice(0, 80)}`, '', () => (location.hash = '#/equipe'));
  });

  return { mount, unmount() { offs.forEach(f => f()); } };
})();
