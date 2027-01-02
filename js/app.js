// Inicialização: login, trilho de navegação, rotas e alertas globais.
(() => {
  const { esc } = Z;
  const NAV = [
    { key: 'inbox', label: 'Atendimento', icon: 'inbox' },
    { key: 'mayara', label: 'Atendentes de IA', icon: 'bot', perm: 'admin.configurar' },
    { key: 'contatos', label: 'Contatos', icon: 'contacts', view: 'contacts' },
    { key: 'crm', label: 'Funil de vendas', icon: 'crm', perm: 'crm.usar' },
    { key: 'agenda', label: 'Agenda e follow-ups', icon: 'agenda' },
    { key: 'lembretes', label: 'Lembretes', icon: 'sino', perm: 'admin.configurar' },
    { key: 'campanhas', label: 'Campanhas', icon: 'campaign', view: 'campaigns', perm: 'campanhas.gerenciar' },
    { key: 'equipe', label: 'Chat da equipe', icon: 'team', view: 'team' },
    { key: 'painel', label: 'Painel gerencial', icon: 'dash', view: 'dashboard', perm: 'relatorios.ver' },
    { key: 'admin', label: 'Administração', icon: 'admin', perm: 'admin.configurar' },
  ];
  let current = null;

  function loginScreen(msg = '') {
    Z.$('#root').innerHTML = `<div class="login"><form class="card pad" id="f" style="padding:28px">
      <div class="brand">ZapDesk<span>Atendimento, vendas e campanhas no WhatsApp</span></div>
      <label class="field">E-mail<input class="input" name="email" type="email" required autocomplete="username"></label>
      <label class="field">Senha<input class="input" name="password" type="password" required autocomplete="current-password"></label>
      <div class="err" id="err">${esc(msg)}</div>
      <button class="btn primary" style="justify-content:center">Entrar</button>
      <button type="button" class="btn ghost sm" id="esqueci" style="justify-self:center">Esqueci minha senha</button></form></div>`;
    Z.olho(Z.$('#f'));
    Z.$('#esqueci').onclick = async () => {
      const email = await Z.prompt('Esqueci minha senha', { label: 'Seu e-mail de acesso', value: Z.$('[name=email]').value, okLabel: 'Pedir nova senha' });
      if (!email) return;
      try { await Z.conta('/esqueci', { email }); } catch {}
      Z.toast('Pedido enviado. O administrador vai gerar uma senha provisória e te passar.');
    };
    Z.$('#f').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await Z.api('/auth/login', { body: Z.formData(e.target) });
        Z.token = r.token; localStorage.setItem('zd_token', r.token);
        start();
      } catch (err) { Z.$('#err').textContent = err.message; }
    };
    Z.$('[name=email]').focus();
  }

  async function start() {
    try { Z.me = await Z.api('/auth/me'); await Z.loadLookups(); }
    catch { return Z.token ? semConexao() : loginScreen(); }   // falha de internet não derruba o login
    manterLogado();
    try { if ((await Z.conta('/status')).trocar_senha) await Z.trocarSenha(true); } catch {}
    Z.connect();
    shell();
    window.onhashchange = route;
    route();
    Z.presence = 'online';
    const beat = () => Z.api('/auth/status', { body: { status: Z.presence } }).catch(() => {});
    beat(); setInterval(beat, 60000); // batimento: mantém o atendente disponível para a distribuição
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  }

  // Administrador continua logado: o acesso se renova a cada abertura e de 6 em 6 horas com o app aberto.
  let renovando = 0;
  async function manterLogado() {
    if (!Z.token || Date.now() - renovando < 6 * 36e5) return;
    renovando = Date.now();
    try {
      const usado = Z.token, r = await fetch(Z.API.replace('/zapdesk-api/api', '/zapdesk-fabrica/manter'), { method: 'POST', headers: { Authorization: 'Bearer ' + usado } });
      if (r.status === 401 && Z.token === usado) return Z.logout();
      const d = await r.json();
      if (r.ok && d.token && Z.token === usado) { Z.token = d.token; localStorage.setItem('zd_token', d.token); }
      if (!r.ok) renovando = 0;
    } catch { renovando = 0; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Z.me) manterLogado(); });
  function semConexao() {
    Z.$('#root').innerHTML = '<div class="login"><div class="card pad" style="padding:28px"><div class="brand">ZapDesk<span>Sem conexão no momento. Você continua logado.</span></div><button class="btn primary" id="reabrir" style="justify-content:center">Tentar de novo</button></div></div>';
    const t = setTimeout(start, 5000); Z.$('#reabrir').onclick = () => { clearTimeout(t); start(); };
  }

  function shell() {
    const items = NAV.filter(n => !n.perm || Z.can(n.perm));
    Z.$('#root').innerHTML = `<div class="app">
      <nav class="rail" aria-label="Módulos"><div class="logo">ZD</div>
        ${items.map(n => `<a href="#/${n.key}" data-nav="${n.key}" data-tip="${n.label}" aria-label="${n.label}">${Z.icon[n.icon]}<span class="badge hidden" id="b-${n.key}"></span></a>`).join('')}
        <div class="me stack" style="justify-items:center">
          <button class="btn ghost sm" id="presence" title="Seu status" style="color:#fff"><span class="dot online" id="pdot"></span></button>
          <a href="#" id="minhasenha" data-tip="Trocar minha senha" aria-label="Trocar minha senha">${Z.icon.chave}</a>
          <a href="#" id="logout" data-tip="Sair" aria-label="Sair">${Z.icon.logout}</a></div>
      </nav>
      <main class="main" id="main"></main></div>`;
    Z.$('#minhasenha').onclick = (e) => { e.preventDefault(); Z.trocarSenha(); };
    Z.$('#logout').onclick = async (e) => { e.preventDefault(); await Z.api('/auth/status', { body: { status: 'offline' } }).catch(() => {}); Z.logout(); };
    const order = ['online', 'away', 'offline']; let st = 'online';
    const label = { online: 'Disponível — recebe novos atendimentos', away: 'Ausente — não recebe novos', offline: 'Offline' };
    Z.$('#presence').title = label[st];
    Z.$('#presence').onclick = Z.guard(async () => {
      st = order[(order.indexOf(st) + 1) % order.length]; Z.presence = st;
      await Z.api('/auth/status', { body: { status: st } });
      Z.$('#pdot').className = 'dot ' + st; Z.$('#presence').title = label[st];
      Z.toast(label[st]);
    });
  }

  Z.app = {
    setBadge(key, n) { const b = Z.$('#b-' + key); if (!b) return; b.textContent = n > 99 ? '99+' : n; b.classList.toggle('hidden', !n); },
  };

  function route() {
    const [, key = 'inbox', id] = (location.hash || '#/inbox').split('/');
    const nav = NAV.find(n => n.key === key) || NAV[0];
    if (nav.perm && !Z.can(nav.perm)) { location.hash = '#/inbox'; return; }
    // Abrir outro ticket dentro da própria inbox não remonta a tela.
    if (current?.key === nav.key && nav.key === 'inbox' && id && current.view.open) return current.view.open(+id);
    current?.view.unmount?.();
    Z.$$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === nav.key));
    const view = Z.views[nav.view || nav.key];
    const el = document.createElement('div');
    el.style.height = '100%';
    Z.$('#main').replaceChildren(el);
    view.mount(el, { id });
    current = { key: nav.key, view };
    document.title = `${nav.label} · ZapDesk`;
  }

  function notify(title, body, hash) {
    Z.toast(`${title}: ${body}`, 'warn', () => (location.hash = hash));
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(title, { body }); n.onclick = () => { window.focus(); location.hash = hash; };
    }
  }

  // Alertas globais em qualquer tela.
  Z.on('followup:due', (f) => notify('Follow-up', `${f.title}${f.contact_name ? ' · ' + f.contact_name : ''}`, f.deal_id ? `#/crm/${f.deal_id}` : '#/agenda'));
  Z.on('sla:breach', ({ conversationId, minutes }) => notify('Cliente esperando', `Atendimento #${conversationId} sem resposta há mais de ${minutes} min`, `#/inbox/${conversationId}`));
  Z.on('conversation:assigned', ({ conversation, previousAssignee }) => {
    if (conversation.assignee_id === Z.me.id && previousAssignee !== Z.me.id && current?.key !== 'inbox')
      notify('Novo atendimento para você', conversation.contact_name || Z.phone(conversation.wa_id), `#/inbox/${conversation.id}`);
  });
  Z.on('message:new', ({ conversation, message }) => {
    if (message.direction === 'in' && conversation.assignee_id === Z.me.id && (document.hidden || current?.key !== 'inbox'))
      notify(conversation.contact_name || Z.phone(conversation.wa_id), (message.body || '[mídia]').slice(0, 80), `#/inbox/${conversation.id}`);
  });

  // Login único com o Radar Horizontal: a sessão do Radar (mesmo navegador, ou enviada pelo Radar quando o ZapDesk abre dentro dele)
  // vira um acesso do ZapDesk, sem outra senha. Sem sessão do Radar, aparece o login normal.
  const RADAR_ORIGENS = ['https://luizcastrosax.github.io', 'https://atendimento.horizontalmodapraia.com'];
  let entrando = false;
  async function entrarComRadar(accessToken) {
    if (!accessToken || entrando || Z.token) return false;
    entrando = true;
    try {
      const res = await fetch(Z.API.replace('/zapdesk-api/api', '/zapdesk-fabrica/entrar-radar'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: accessToken }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.token) return false;
      Z.token = d.token; localStorage.setItem('zd_token', d.token);
      start(); return true;
    } catch { return false; } finally { entrando = false; }
  }
  const sessaoRadarLocal = () => { try { return JSON.parse(localStorage.getItem('radar-horizontal-auth') || 'null')?.access_token || null; } catch { return null; } };
  window.addEventListener('message', (e) => {
    if (!RADAR_ORIGENS.includes(e.origin) || e.data?.tipo !== 'radar-sessao') return;
    if (!Z.token) entrarComRadar(e.data.access_token);
  });
  if (window.parent !== window) try { window.parent.postMessage({ tipo: 'zapdesk-pronto' }, '*'); } catch {}

  if (Z.token) start();
  else entrarComRadar(sessaoRadarLocal()).then(ok => { if (!ok && !Z.token) loginScreen(); });
})();

// Celular: ao fechar o teclado, o iPhone às vezes deixa a página deslocada. Volta ao lugar, sem mexer no zoom feito com os dedos.
addEventListener('focusout', () => setTimeout(() => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || (window.visualViewport?.scale ?? 1) > 1.05) return;
  if (scrollX || scrollY) scrollTo(0, 0);
}, 120));
