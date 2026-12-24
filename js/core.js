// Núcleo do painel: estado, chamadas à API, utilitários de UI, tempo real.
const Z = window.Z = {
  token: localStorage.getItem('zd_token'),
  me: null,
  socket: null,
  lookups: { departments: [], tags: [], channels: [], users: [], templates: [], quickReplies: [] },
  views: {},
  bus: new EventTarget(),
};

// Endereço da API (função do Supabase). O painel pode ficar em qualquer hospedagem estática.
Z.API = 'https://ekhfnkwmphktbjqxlfub.supabase.co/functions/v1/zapdesk-api/api';

Z.api = async (path, opts = {}) => {
  const headers = { ...(opts.headers || {}) };
  if (Z.token) headers.Authorization = 'Bearer ' + Z.token;
  let body = opts.body;
  if (body && !(body instanceof FormData) && typeof body !== 'string') { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const res = await fetch(Z.API + path, { method: opts.method || (body ? 'POST' : 'GET'), headers, body });
  if (res.status === 401 && path !== '/auth/login') { Z.logout(); throw new Error('Sessão expirada. Entre novamente.'); }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data.error || 'Falha na operação');
  return data;
};

Z.download = async (path, filename) => {
  const res = await fetch(Z.API + path, { headers: { Authorization: 'Bearer ' + Z.token } });
  if (!res.ok) return Z.toast('Não foi possível gerar o arquivo.', 'err');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: filename });
  a.click(); URL.revokeObjectURL(a.href);
};

Z.esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
Z.$ = (sel, el = document) => el.querySelector(sel);
Z.$$ = (sel, el = document) => [...el.querySelectorAll(sel)];
Z.can = (perm) => Z.me?.permissions?.includes(perm);
Z.isManager = () => ['admin', 'supervisor'].includes(Z.me?.role);

// Datas do servidor vêm em UTC "AAAA-MM-DD HH:MM:SS".
Z.date = (s) => (s ? new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z')) : null);
Z.fmtTime = (s) => Z.date(s)?.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) || '';
Z.fmtDate = (s) => Z.date(s)?.toLocaleDateString('pt-BR') || '';
Z.fmtDateTime = (s) => Z.date(s)?.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) || '';
Z.relTime = (s) => {
  const d = Z.date(s); if (!d) return '';
  const min = Math.round((Date.now() - d) / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  if (min < 1440) return d.toDateString() === new Date().toDateString() ? Z.fmtTime(s) : 'ontem';
  return Z.fmtDate(s);
};
Z.minutesSince = (s) => (Z.date(s) ? (Date.now() - Z.date(s)) / 60000 : 0);
Z.money = (cents) => (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
Z.phone = (wa) => {
  const d = String(wa || '');
  const m = d.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : '+' + d;
};
Z.initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(p => p[0]).join('').toUpperCase() || '?';
Z.colorFor = (str) => { const pal = ['#12715b', '#2f5d9a', '#8a5a9e', '#b4632f', '#3f7d2a', '#9a3b5b', '#2f7f8f']; let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return pal[h % pal.length]; };
Z.avatar = (name, key) => `<span class="avatar" style="--c:${Z.colorFor(key || name)}">${Z.esc(Z.initials(name))}</span>`;
Z.chip = (t, removable) => `<span class="chip" style="--c:${Z.esc(t.color)}">${Z.esc(t.name)}${removable ? ` <button data-rm-tag="${t.id}" aria-label="Remover etiqueta">×</button>` : ''}</span>`;
Z.STATUS = { queued: 'Na fila', open: 'Em atendimento', pending: 'Aguardando cliente', resolved: 'Encerrado' };
Z.PRIO = { low: 'Baixa', normal: 'Normal', high: 'Alta', urgent: 'Urgente' };
Z.ROLE = { admin: 'Administrador', supervisor: 'Supervisor', agent: 'Atendente' };
Z.options = (list, sel, label = 'name', placeholder) =>
  (placeholder !== undefined ? `<option value="">${Z.esc(placeholder)}</option>` : '') +
  list.map(o => `<option value="${o.id}" ${String(o.id) === String(sel) ? 'selected' : ''}>${Z.esc(typeof label === 'function' ? label(o) : o[label])}</option>`).join('');

Z.toast = (text, kind = '', onClick) => {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  el.onclick = () => { onClick?.(); el.remove(); };
  Z.$('#toasts').append(el);
  setTimeout(() => el.remove(), 6000);
};

// Gaveta lateral e modal. Fecham com Esc ou clique fora.
Z.overlay = (html, { center = false } = {}) => {
  const ov = document.createElement('div');
  ov.className = 'overlay' + (center ? ' center' : '');
  ov.innerHTML = center ? `<div class="modal" role="dialog" aria-modal="true">${html}</div>` : `<aside class="drawer" role="dialog" aria-modal="true">${html}</aside>`;
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => e.key === 'Escape' && close();
  ov.addEventListener('mousedown', (e) => e.target === ov && close());
  document.addEventListener('keydown', onKey);
  ov.addEventListener('click', (e) => e.target.closest('[data-close]') && close());
  document.body.append(ov);
  ov.querySelector('input, select, textarea')?.focus();
  return { el: ov.firstElementChild, close };
};
Z.closeBtn = `<button class="btn ghost sm" data-close aria-label="Fechar">✕</button>`;

Z.confirm = (text, okLabel = 'Confirmar') => new Promise((resolve) => {
  const m = Z.overlay(`<header><h2>${Z.esc(text)}</h2></header><div class="row"><span class="spacer"></span>
    <button class="btn" data-close>Voltar</button><button class="btn primary" id="ok">${Z.esc(okLabel)}</button></div>`, { center: true });
  m.el.querySelector('#ok').onclick = () => { m.close(); resolve(true); };
  m.el.closest('.overlay').addEventListener('click', (e) => e.target.closest('[data-close]') && resolve(false));
});

Z.prompt = (title, { label = '', value = '', textarea = false, okLabel = 'Salvar' } = {}) => new Promise((resolve) => {
  const m = Z.overlay(`<header><h2>${Z.esc(title)}</h2>${Z.closeBtn}</header>
    <label class="field">${Z.esc(label)}${textarea ? `<textarea class="input" id="pv">${Z.esc(value)}</textarea>` : `<input class="input" id="pv" value="${Z.esc(value)}">`}</label>
    <div class="row"><span class="spacer"></span><button class="btn primary" id="ok">${Z.esc(okLabel)}</button></div>`, { center: true });
  const go = () => { const v = m.el.querySelector('#pv').value.trim(); m.close(); resolve(v || null); };
  m.el.querySelector('#ok').onclick = go;
  if (!textarea) m.el.querySelector('#pv').onkeydown = (e) => e.key === 'Enter' && go();
});

// Envio de formulário com tratamento de erro padronizado.
Z.formData = (form) => Object.fromEntries(new FormData(form).entries());
Z.guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { Z.toast(e.message, 'err'); } };

Z.loadLookups = async () => {
  const [departments, tags, channels, users, templates, quickReplies] = await Promise.all([
    Z.api('/departments'), Z.api('/tags'), Z.api('/channels'), Z.api('/users'), Z.api('/templates'), Z.api('/quick-replies')]);
  Object.assign(Z.lookups, { departments, tags, channels, users, templates, quickReplies });
};

Z.logout = () => { localStorage.removeItem('zd_token'); Z.token = null; Z.socket?.disconnect(); location.hash = ''; location.reload(); };

// Tempo real: canais do Supabase Realtime autorizados pelo servidor (ver /auth/me).
Z.connect = () => {
  const rt = Z.me?.realtime;
  if (!rt || !window.supabase) return;
  const client = window.supabase.createClient(rt.url, rt.key, { auth: { persistSession: false } });
  const seen = new Set();
  Z.channels = rt.topics.map(topic => client.channel(topic)
    .on('broadcast', { event: '*' }, ({ event, payload }) => {
      if (payload?._eid) { if (seen.has(payload._eid)) return; seen.add(payload._eid); if (seen.size > 500) seen.clear(); }
      Z.bus.dispatchEvent(new CustomEvent(event, { detail: payload }));
    }).subscribe());
  Z.socket = { disconnect: () => Z.channels.forEach(c => client.removeChannel(c)) };
};
Z.on = (ev, fn) => { const h = (e) => fn(e.detail); Z.bus.addEventListener(ev, h); return () => Z.bus.removeEventListener(ev, h); };

// Ícones de traço simples, desenhados para o trilho de navegação.
Z.icon = {
  bot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4M9 13v1M15 13v1M2 13v2M22 13v2"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v14H4z"/><path d="M4 13h4l2 3h4l2-3h4"/></svg>',
  contacts: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 19c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2 .7 3.2 2.3 3.6 5"/></svg>',
  crm: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18l-7 8v6l-4-2v-4z"/></svg>',
  agenda: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8.5 14.5l2 2 4-4"/></svg>',
  campaign: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4h3l7 4V6l-7 4z"/><path d="M17.5 9a4 4 0 0 1 0 6"/></svg>',
  schedule: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  team: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h11v8H8l-4 3z"/><path d="M15 9h5v8l-3-2h-6v-2"/></svg>',
  dash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/></svg>',
};

// Gráficos simples em SVG (sem dependências).
Z.barList = (rows, { label = 'name', value = 'total', fmt = (v) => v, color } = {}) => {
  const max = Math.max(1, ...rows.map(r => +r[value] || 0));
  if (!rows.length) return '<p class="muted small">Sem dados no período.</p>';
  return `<div class="bars">${rows.map(r => `<div class="bar"><span class="lbl" title="${Z.esc(r[label])}">${Z.esc(r[label])}</span>
    <span class="track"><span class="fill" style="width:${((+r[value] || 0) / max) * 100}%;${r.color || color ? `background:${Z.esc(r.color || color)}` : ''}"></span></span>
    <span class="n">${Z.esc(fmt(r[value] || 0))}</span></div>`).join('')}</div>`;
};
Z.columnChart = (points, { h = 180 } = {}) => {
  if (!points.length) return '<p class="muted small">Sem dados no período.</p>';
  const w = 600, pad = 24, max = Math.max(1, ...points.map(p => p.v));
  const bw = (w - pad) / points.length;
  const step = Math.ceil(points.length / 12);
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Gráfico de colunas">
    ${points.map((p, i) => { const bh = (p.v / max) * (h - 34); return `<rect x="${pad + i * bw + 2}" y="${h - 18 - bh}" width="${Math.max(2, bw - 4)}" height="${bh}" rx="2" fill="var(--tide)"><title>${Z.esc(p.l)}: ${p.v}</title></rect>
      ${i % step === 0 ? `<text x="${pad + i * bw + bw / 2}" y="${h - 4}" text-anchor="middle">${Z.esc(p.l)}</text>` : ''}`; }).join('')}
    <text x="0" y="12">${max}</text></svg>`;
};

// Calcula a régua de espera (elemento-assinatura da fila).
Z.SLA_MIN = 5;
Z.waitState = (conv) => {
  if (conv.status === 'resolved' || conv.first_response_at || !conv.last_inbound_at) return null;
  const min = Z.minutesSince(conv.created_at);
  const ratio = Math.min(1, min / Z.SLA_MIN);
  return { min, pct: Math.max(4, ratio * 100), cls: min >= Z.SLA_MIN ? 'late' : min >= Z.SLA_MIN * .6 ? 'warn' : '' };
};
Z.waitText = (min) => (min < 1 ? '<1 min' : min < 60 ? `${Math.floor(min)} min` : `${Math.floor(min / 60)}h${String(Math.floor(min % 60)).padStart(2, '0')}`);
