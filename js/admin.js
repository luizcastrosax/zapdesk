// Painel administrativo: usuários e permissões, setores, números, etiquetas,
// respostas rápidas, templates, etapas do funil, auditoria e simulador.
Z.views.admin = (() => {
  const { esc } = Z;
  let root, tab = 'users';
  const TABS = { users: 'Usuários', departments: 'Equipes', channels: 'Números de WhatsApp', tags: 'Etiquetas', quick: 'Respostas rápidas',
    templates: 'Templates', funnel: 'Funil', audit: 'Auditoria', sim: 'Simulador', ia: 'Treinar IA' };
  const PERM = { 'inbox.ver_todos': 'Ver todas as conversas', 'inbox.transferir': 'Transferir conversas de outros', 'contatos.editar': 'Editar e importar contatos',
    'contatos.exportar': 'Exportar contatos', 'crm.usar': 'Usar o CRM', 'crm.ver_todos': 'Ver oportunidades de todos', 'campanhas.gerenciar': 'Criar e disparar campanhas',
    'relatorios.ver': 'Ver relatórios', 'admin.configurar': 'Configurar o sistema' };
  const DAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

  function mount(r, params) {
    root = r;
    if (params.id && TABS[params.id]) tab = params.id;
    root.innerHTML = `<div class="page"><div class="pagehead"><h1>Administração</h1></div>
      <div class="subtabs" role="tablist">${Object.entries(TABS).map(([k, v]) => `<button data-t="${k}">${v}</button>`).join('')}</div><div id="body"></div></div>`;
    Z.$$('[data-t]', root).forEach(b => b.onclick = () => { tab = b.dataset.t; history.replaceState(null, '', '#/admin/' + tab); render(); });
    render();
  }

  async function refresh() { await Z.loadLookups(); render(); }

  async function render() {
    Z.$$('[data-t]', root).forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    const body = Z.$('#body', root);
    try { await ({ users, departments, channels, tags, quick, templates, funnel, audit, sim, ia })[tab](body); } catch (e) { Z.toast(e.message, 'err'); }
  }

  // ---------- Usuários ----------
  async function users(body) {
    const list = await Z.api('/users');
    try { const ped = await Z.conta('/pedidos'); list.forEach(u => { u.pediu_senha_em = ped.find(p => p.id === u.id)?.pediu_senha_em || null; }); } catch {}
    body.innerHTML = `<div class="row" style="margin-bottom:12px"><span class="muted small">Atendentes só acessam as conversas dos setores em que estão e o que for liberado nas permissões.</span><span class="spacer"></span><button class="btn primary" id="new">Novo usuário</button></div>
      <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th>Nome</th><th>Papel</th><th>Equipes</th><th class="hide-m">Limite simultâneo</th><th>Situação</th></tr></thead><tbody>
      ${agentes().map(a => `<tr class="click" data-ia="${a.id}"><td><span class="dot online"></span> <b>${esc(a.nome)}</b><br><span class="small muted">Atendente de IA · toque para conversar</span></td><td>Assistente virtual</td><td>${esc(EMPRESA[a.nome] || '')}</td><td class="hide-m">—</td><td>Em treino</td></tr>`).join('')}
      ${list.map(u => `<tr class="click" data-id="${u.id}"><td><span class="dot ${u.status}"></span> <b>${esc(u.name)}</b>${u.pediu_senha_em ? ' <span class="pill-senha">pediu nova senha</span>' : ''}<br><span class="small muted">${esc(u.email)}</span></td>
        <td>${Z.ROLE[u.role]}</td><td>${u.departments.map(id => esc(Z.lookups.departments.find(d => d.id === id)?.name || '')).join(', ') || '—'}</td>
        <td class="hide-m">${u.max_concurrent}</td><td>${u.active ? 'Ativo' : '<span style="color:var(--red)">Desativado</span>'}</td></tr>`).join('')}</tbody></table></div>`;
    Z.$$('[data-ia]', body).forEach(tr => tr.onclick = () => { escolhido = +tr.dataset.ia; location.hash = '#/mayara'; });
    Z.$('#new', body).onclick = () => userDialog();
    Z.$$('tr[data-id]', body).forEach(tr => tr.onclick = () => userDialog(list.find(u => u.id === +tr.dataset.id)));
  }

  async function userDialog(u) {
    const perms = await Z.api('/permissions');
    const isNew = !u;
    const m = Z.overlay(`<header><h2>${isNew ? 'Novo usuário' : esc(u.name)}</h2>${Z.closeBtn}</header>
      <form class="stack" id="f">
        <div class="grid2"><label class="field">Nome<input class="input" name="name" required value="${esc(u?.name || '')}"></label>
          <label class="field">E-mail de acesso<input class="input" type="email" name="email" required value="${esc(u?.email || '')}"></label></div>
        <div class="grid2"><label class="field">${isNew ? 'Senha' : 'Nova senha (deixe em branco para manter)'}<input class="input" type="password" name="password" ${isNew ? 'required minlength="6"' : ''} autocomplete="new-password"></label>
          <label class="field">Papel<select class="input" name="role">${Object.entries(Z.ROLE).map(([k, v]) => `<option value="${k}" ${u?.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
        <label class="field">Máximo de atendimentos simultâneos (distribuição automática)<input class="input" type="number" name="max" min="1" max="100" value="${u?.max_concurrent || 8}"></label>
        <div class="field">Equipes (setores) que atende<div class="checks">${Z.lookups.departments.map(d => `<label><input type="checkbox" name="dep" value="${d.id}" ${u?.departments.includes(d.id) ? 'checked' : ''}> ${esc(d.name)}</label>`).join('')}</div></div>
        <div class="field">Permissões extras <span class="muted">(administrador tem todas; supervisor tem todas menos configurar o sistema)</span>
          <div class="checks">${perms.map(p => `<label><input type="checkbox" name="perm" value="${p}" ${u?.permissions.includes(p) ? 'checked' : ''}> ${PERM[p] || p}</label>`).join('')}</div></div>
        ${isNew ? '' : `<label class="row"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Usuário ativo (desativar devolve as conversas dele para a fila)</label>`}
        ${isNew ? '' : `<div class="row" style="flex-wrap:wrap;gap:8px"><button type="button" class="btn" id="prov">Gerar senha provisória</button><span class="small muted">${u.pediu_senha_em ? 'Esta pessoa pediu uma nova senha. ' : ''}A pessoa entra com ela e cria a própria senha no primeiro acesso.</span></div>`}
        <div class="row"><span class="spacer"></span><button class="btn primary">${isNew ? 'Criar usuário' : 'Salvar alterações'}</button></div>
      </form>`, { center: true });
    Z.olho(m.el);
    const prov = m.el.querySelector('#prov');
    if (prov) prov.onclick = Z.guard(async () => {
      if (!await Z.confirm(`Gerar uma senha provisória para ${u.name}? A senha atual dela deixa de valer.`, 'Gerar senha')) return;
      const r = await Z.conta('/provisoria', { userId: u.id });
      m.close();
      const v = Z.overlay(`<header><h2>Senha provisória de ${esc(r.nome)}</h2>${Z.closeBtn}</header>
        <p class="small muted">Passe esta senha para a pessoa. Ela entra com o e-mail dela e esta senha, e o sistema pede para criar uma senha nova. Esta tela não mostra a senha de novo.</p>
        <div class="row" style="gap:8px"><code style="font-size:22px;letter-spacing:.08em;padding:8px 12px;border:1px solid var(--line);border-radius:8px">${esc(r.senha)}</code>
          <button class="btn" id="copiar">Copiar</button></div>`, { center: true });
      v.el.querySelector('#copiar').onclick = async () => { try { await navigator.clipboard.writeText(r.senha); Z.toast('Senha copiada.'); } catch { Z.toast('Copie a senha manualmente.', 'err'); } };
      refresh();
    });
    m.el.querySelector('#f').onsubmit = Z.guard(async (e) => {
      e.preventDefault(); const f = e.target;
      const body = { name: f.name.value, email: f.email.value, role: f.role.value, max_concurrent: +f.max.value,
        departments: Z.$$('[name=dep]:checked', f).map(x => +x.value), permissions: Z.$$('[name=perm]:checked', f).map(x => x.value) };
      if (f.password.value) body.password = f.password.value;
      if (isNew) await Z.api('/users', { body }); else { body.active = f.active.checked; await Z.api('/users/' + u.id, { method: 'PUT', body }); }
      m.close(); Z.toast(isNew ? 'Usuário criado.' : 'Usuário atualizado.'); refresh();
    });
  }

  // ---------- Setores / equipes ----------
  function departments(body) {
    simpleList(body, {
      rows: Z.lookups.departments, cols: (d) => `<span class="dot" style="background:${esc(d.color)}"></span> <b>${esc(d.name)}</b>`,
      hint: 'Equipes recebem as conversas dos números e organizam a fila. Cada atendente pode estar em várias.',
      add: async () => { const name = await Z.prompt('Nova equipe', { label: 'Nome (ex.: Vendas, Suporte, Financeiro)' }); if (name) { await Z.api('/departments', { body: { name } }); refresh(); } },
      edit: async (d) => { const name = await Z.prompt('Renomear equipe', { label: 'Nome', value: d.name }); if (name) { await Z.api('/departments/' + d.id, { method: 'PUT', body: { name } }); refresh(); } },
      del: async (d) => { if (await Z.confirm(`Excluir a equipe ${d.name}?`, 'Excluir')) { await Z.api('/departments/' + d.id, { method: 'DELETE' }); refresh(); } },
    });
  }

  // ---------- Canais / números ----------
  function channels(body) {
    const base = Z.API.replace(/\/api$/, '');
    body.innerHTML = `<div class="card pad stack" style="margin-bottom:12px">
        <h3>Como conectar um número oficial</h3><a href="./coex.html">Coexistência e conhecimento · Mayara e Luiz Castro</a><p>Para coexistência, use o cadastro específico acima. As instruções seguintes são para a integração direta.</p>
        <p class="small" style="margin:0">No Meta for Developers, crie um app do tipo Business com o produto WhatsApp, adicione o número e gere um token permanente de usuário do sistema.
          Cadastre o <b>ID do número</b> e o <b>token</b> abaixo. Em Webhooks, use a URL de retorno <b>${esc(base)}/webhook/whatsapp</b> e o token de verificação definido em WA_VERIFY_TOKEN no .env, assinando o campo <b>messages</b>.
          Números sem token funcionam em modo simulado, para treino.</p></div>
      <div class="row" style="margin-bottom:12px"><span class="spacer"></span><button class="btn primary" id="new">Adicionar número</button></div>
      <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th>Número</th><th>Equipe padrão</th><th>Conexão</th><th>Distribuição</th><th>Situação</th></tr></thead><tbody>
      ${Z.lookups.channels.map(c => `<tr class="click" data-id="${c.id}"><td><b>${esc(c.name)}</b><br><span class="small muted">${esc(c.display_phone)}</span></td>
        <td>${esc(Z.lookups.departments.find(d => d.id === c.default_department_id)?.name || '—')}</td>
        <td>${c.access_token ? '<span class="chip" style="--c:var(--tide)">API oficial</span>' : '<span class="chip" style="--c:var(--amber)">Simulado</span>'}</td>
        <td>${c.auto_assign ? 'Automática' : 'Manual'}</td><td>${c.active ? 'Ativo' : 'Inativo'}</td></tr>`).join('')}</tbody></table></div>`;
    Z.$('#new', body).onclick = () => channelDialog();
    Z.$$('tr[data-id]', body).forEach(tr => tr.onclick = () => channelDialog(Z.lookups.channels.find(c => c.id === +tr.dataset.id)));
  }

  function channelDialog(c) {
    const isNew = !c;
    let hours = {}; try { hours = JSON.parse(c?.business_hours || '{}') || {}; } catch {}
    const m = Z.overlay(`<header><h2>${isNew ? 'Adicionar número' : esc(c.name)}</h2>${Z.closeBtn}</header>
      <form class="stack" id="f">
        <div class="grid2"><label class="field">Nome interno<input class="input" name="name" required value="${esc(c?.name || '')}" placeholder="Ex.: Horizontal Vendas"></label>
          <label class="field">Telefone exibido<input class="input" name="display_phone" required value="${esc(c?.display_phone || '')}" placeholder="+55 82 99999-0000"></label></div>
        <label class="field">ID do número (Phone number ID da Meta)<input class="input" name="phone_number_id" value="${esc(c?.phone_number_id || '')}"></label>
        <label class="field">Token de acesso permanente<input class="input" name="access_token" value="${esc(c?.access_token || '')}" autocomplete="off" placeholder="Deixe vazio para modo simulado"></label>
        <label class="field">Equipe que recebe as conversas<select class="input" name="dep">${Z.options(Z.lookups.departments, c?.default_department_id, 'name', 'Sem equipe')}</select></label>
        <label class="field">Mensagem de boas-vindas (no horário de atendimento)<textarea class="input" name="greeting">${esc(c?.greeting || '')}</textarea></label>
        <label class="field">Mensagem fora do horário<textarea class="input" name="away">${esc(c?.away_message || '')}</textarea></label>
        <div class="field">Horário de atendimento<div class="stack">${DAYS.map((d, i) => `<div class="row small"><label class="row" style="width:110px"><input type="checkbox" data-day="${i}" ${hours[i] ? 'checked' : ''}> ${d}</label>
          <input class="input" type="time" data-from="${i}" value="${hours[i]?.[0] || '08:00'}" style="max-width:120px"> às <input class="input" type="time" data-to="${i}" value="${hours[i]?.[1] || '18:00'}" style="max-width:120px"></div>`).join('')}</div></div>
        <label class="row"><input type="checkbox" name="auto" ${c?.auto_assign !== 0 ? 'checked' : ''}> Distribuir automaticamente entre os atendentes online da equipe</label>
        <label class="row"><input type="checkbox" name="active" ${c?.active !== 0 ? 'checked' : ''}> Número ativo</label>
        <div class="row"><span class="spacer"></span><button class="btn primary">${isNew ? 'Adicionar número' : 'Salvar alterações'}</button></div>
      </form>`, { center: true });
    m.el.querySelector('#f').onsubmit = Z.guard(async (e) => {
      e.preventDefault(); const f = e.target;
      const bh = {}; Z.$$('[data-day]', f).forEach(cb => { if (cb.checked) { const i = cb.dataset.day; bh[i] = [Z.$(`[data-from="${i}"]`, f).value, Z.$(`[data-to="${i}"]`, f).value]; } });
      const body = { name: f.name.value, display_phone: f.display_phone.value, phone_number_id: f.phone_number_id.value || null, access_token: f.access_token.value || null,
        default_department_id: +f.dep.value || null, greeting: f.greeting.value, away_message: f.away.value, business_hours: Object.keys(bh).length ? bh : null,
        auto_assign: f.auto.checked, active: f.active.checked };
      if (isNew) await Z.api('/channels', { body }); else await Z.api('/channels/' + c.id, { method: 'PUT', body });
      m.close(); Z.toast(isNew ? 'Número adicionado.' : 'Número atualizado.'); refresh();
    });
  }

  // ---------- Etiquetas ----------
  function tags(body) {
    simpleList(body, {
      rows: Z.lookups.tags, cols: (t) => Z.chip(t),
      hint: 'Etiquetas classificam conversas e contatos e servem de público para campanhas.',
      add: () => tagDialog(), edit: (t) => tagDialog(t),
      del: async (t) => { if (await Z.confirm(`Excluir a etiqueta ${t.name}?`, 'Excluir')) { await Z.api('/tags/' + t.id, { method: 'DELETE' }); refresh(); } },
    });
  }
  function tagDialog(t) {
    const m = Z.overlay(`<header><h2>${t ? 'Editar etiqueta' : 'Nova etiqueta'}</h2>${Z.closeBtn}</header>
      <div class="row"><input class="input" id="n" value="${esc(t?.name || '')}" placeholder="Nome"><input type="color" id="c" value="${esc(t?.color || '#8a6d3b')}" aria-label="Cor"></div>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Salvar</button></div>`, { center: true });
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const body = { name: m.el.querySelector('#n').value.trim(), color: m.el.querySelector('#c').value };
      if (!body.name) throw new Error('Informe o nome.');
      if (t) await Z.api('/tags/' + t.id, { method: 'PUT', body }); else await Z.api('/tags', { body });
      m.close(); refresh();
    });
  }

  // ---------- Respostas rápidas ----------
  function quick(body) {
    simpleList(body, {
      rows: Z.lookups.quickReplies, cols: (q) => `<b>${esc(q.shortcut)}</b><br><span class="small muted">${esc(q.body)}</span>`,
      hint: 'No chat, digite / para buscar. Use {nome} para o primeiro nome do cliente e {atendente} para o seu.',
      add: () => quickDialog(), edit: (q) => quickDialog(q),
      del: async (q) => { if (await Z.confirm(`Excluir ${q.shortcut}?`, 'Excluir')) { await Z.api('/quick-replies/' + q.id, { method: 'DELETE' }); refresh(); } },
    });
  }
  function quickDialog(q) {
    const m = Z.overlay(`<header><h2>${q ? 'Editar resposta rápida' : 'Nova resposta rápida'}</h2>${Z.closeBtn}</header>
      <label class="field">Atalho<input class="input" id="s" value="${esc(q?.shortcut || '/')}" placeholder="/pix"></label>
      <label class="field">Texto<textarea class="input" id="b">${esc(q?.body || '')}</textarea></label>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Salvar</button></div>`, { center: true });
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const body = { shortcut: m.el.querySelector('#s').value.trim(), body: m.el.querySelector('#b').value.trim() };
      if (q) await Z.api('/quick-replies/' + q.id, { method: 'PUT', body }); else await Z.api('/quick-replies', { body });
      m.close(); refresh();
    });
  }

  // ---------- Templates ----------
  function templates(body) {
    simpleList(body, {
      rows: Z.lookups.templates, cols: (t) => `<b>${esc(t.name)}</b> <span class="chip">${esc(t.language)}</span> ${t.channel_name ? `<span class="chip">${esc(t.channel_name)}</span>` : ''}<br><span class="small muted">${esc(t.preview)}</span>`,
      hint: 'Cadastre aqui os templates já aprovados no Gerenciador do WhatsApp da Meta, com o mesmo nome e idioma. Variáveis no formato {{1}}, {{2}}.',
      add: () => {
        const m = Z.overlay(`<header><h2>Novo template</h2>${Z.closeBtn}</header>
          <label class="field">Nome exato na Meta<input class="input" id="n" placeholder="promo_semana"></label>
          <div class="grid2"><label class="field">Idioma<input class="input" id="l" value="pt_BR"></label>
            <label class="field">Número<select class="input" id="c">${Z.options(Z.lookups.channels, '', 'name', 'Todos')}</select></label></div>
          <label class="field">Texto do corpo<textarea class="input" id="p" placeholder="Olá {{1}}, seu pedido {{2}} saiu para entrega."></textarea></label>
          <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Cadastrar template</button></div>`, { center: true });
        m.el.querySelector('#go').onclick = Z.guard(async () => {
          await Z.api('/templates', { body: { name: m.el.querySelector('#n').value.trim(), language: m.el.querySelector('#l').value.trim(), channel_id: +m.el.querySelector('#c').value || null, preview: m.el.querySelector('#p').value.trim() } });
          m.close(); refresh();
        });
      },
      del: async (t) => { if (await Z.confirm(`Remover o template ${t.name}?`, 'Remover')) { await Z.api('/templates/' + t.id, { method: 'DELETE' }); refresh(); } },
    });
  }

  // ---------- Funil ----------
  async function funnel(body) {
    const ps = await Z.api('/pipelines');
    body.innerHTML = ps.map(p => `<div class="card pad stack" style="margin-bottom:12px"><div class="row"><h3>${esc(p.name)}</h3><span class="spacer"></span><button class="btn sm" data-addstage="${p.id}">Adicionar etapa</button></div>
      <table class="t"><thead><tr><th>Etapa</th><th>Chance de fechar</th><th>Tipo</th><th></th></tr></thead><tbody>
      ${p.stages.map(s => `<tr><td>${esc(s.name)}</td><td>${s.probability}%</td><td>${{ open: 'Em andamento', won: 'Ganho', lost: 'Perdido' }[s.kind]}</td>
        <td><button class="btn sm" data-stage="${s.id}" data-name="${esc(s.name)}" data-prob="${s.probability}">Editar</button></td></tr>`).join('')}</tbody></table></div>`).join('')
      + '<button class="btn" id="newp">Criar outro funil</button>';
    Z.$$('[data-addstage]', body).forEach(b => b.onclick = Z.guard(async () => {
      const name = await Z.prompt('Nova etapa', { label: 'Nome da etapa' }); if (!name) return;
      await Z.api(`/pipelines/${b.dataset.addstage}/stages`, { body: { name, probability: 50 } }); render();
    }));
    Z.$$('[data-stage]', body).forEach(b => b.onclick = () => {
      const m = Z.overlay(`<header><h2>Editar etapa</h2>${Z.closeBtn}</header><label class="field">Nome<input class="input" id="n" value="${b.dataset.name}"></label>
        <label class="field">Chance de fechar (%)<input class="input" id="p" type="number" min="0" max="100" value="${b.dataset.prob}"></label>
        <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Salvar</button></div>`, { center: true });
      m.el.querySelector('#go').onclick = Z.guard(async () => { await Z.api('/stages/' + b.dataset.stage, { method: 'PUT', body: { name: m.el.querySelector('#n').value, probability: +m.el.querySelector('#p').value } }); m.close(); render(); });
    });
    Z.$('#newp', body).onclick = Z.guard(async () => { const name = await Z.prompt('Novo funil', { label: 'Nome (ex.: Locação de imóveis)' }); if (name) { await Z.api('/pipelines', { body: { name } }); render(); } });
  }

  // ---------- Auditoria ----------
  async function audit(body) {
    const rows = await Z.api('/audit');
    const A = { create: 'criou', update: 'alterou', delete: 'excluiu', transfer: 'transferiu', status: 'mudou status de', move: 'moveu', export: 'exportou', import: 'importou',
      schedule: 'agendou', start: 'iniciou', pause: 'pausou', cancel: 'cancelou', campaign_done: 'concluiu' };
    body.innerHTML = `<div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Detalhe</th></tr></thead><tbody>
      ${rows.map(a => `<tr><td>${Z.fmtDateTime(a.created_at)}</td><td>${esc(a.user_name || 'Sistema')}</td><td>${A[a.action] || esc(a.action)} ${esc(a.entity || '')} ${a.entity_id ? '#' + a.entity_id : ''}</td>
        <td class="small muted">${esc(a.detail || '')}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nada registrado ainda.</td></tr>'}</tbody></table></div>`;
  }

  // ---------- Simulador ----------
  function sim(body) {
    body.innerHTML = `<div class="card pad stack" style="max-width:520px">
      <p class="small" style="margin:0">Envie uma mensagem como se fosse um cliente, para treinar a equipe e testar filas, distribuição e respostas automáticas sem um número real conectado.</p>
      <label class="field">Chegando pelo número<select class="input" id="ch">${Z.options(Z.lookups.channels, Z.lookups.channels[0]?.id)}</select></label>
      <div class="grid2"><label class="field">Nome do cliente<input class="input" id="nm" value="Cliente Teste"></label>
        <label class="field">Telefone<input class="input" id="ph" value="(82) 99999-${String(Math.floor(Math.random() * 9000) + 1000)}"></label></div>
      <label class="field">Mensagem<textarea class="input" id="bd">Olá! Gostaria de saber preços e prazos.</textarea></label>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Simular mensagem recebida</button></div></div>`;
    Z.$('#go', body).onclick = Z.guard(async () => {
      const r = await Z.api('/simulate/inbound', { body: { channelId: +Z.$('#ch', body).value, name: Z.$('#nm', body).value, from: Z.$('#ph', body).value, body: Z.$('#bd', body).value } });
      Z.toast(r.conversation ? `Mensagem recebida no atendimento #${r.conversation.id}.` : 'Mensagem ignorada (contato bloqueado).', '', () => r.conversation && (location.hash = '#/inbox/' + r.conversation.id));
    });
  }

  // Cada atendente de IA tem um canal chamado "Nome (treino)".
  const EMPRESA = { Mayara: 'Horizontal', 'Luiz Castro': 'iGreen Energy · Radar Energia' };
  const agentes = () => Z.lookups.channels.filter(c => / \(treino\)$/.test(c.name)).map(c => ({ id: c.id, nome: c.name.replace(/ \(treino\)$/, '') }));
  let escolhido = null;

  // ---------- Treino da IA: você escreve como cliente e a IA responde (canal simulado) ----------
  function ia(body) {
    const lista = agentes();
    if (!lista.length) { body.innerHTML = '<div class="card pad">Nenhuma atendente de IA cadastrada.</div>'; return; }
    const canal = lista.find(a => a.id === escolhido) || lista[0]; escolhido = canal.id;
    let conv = null, fone = '', desde = 0, ultimo = '';
    const novo = () => { conv = null; ultimo = ''; desde = 0; fone = '82' + '9' + String(Math.floor(Math.random() * 9e7) + 1e7); };
    novo();
    body.innerHTML = `<div class="tabs" style="max-width:560px;margin-bottom:10px">${lista.map(a => `<button data-ag="${a.id}" class="${a.id === canal.id ? 'on' : ''}">${esc(a.nome)}<br><small class="muted">${esc(EMPRESA[a.nome] || '')}</small></button>`).join('')}</div>
      <details class="card" id="libzd" style="max-width:560px;padding:14px;margin-bottom:12px"></details><div class="card" style="max-width:560px;display:flex;flex-direction:column;height:min(620px,58vh)">
      <div class="row pad" style="padding:10px 14px;border-bottom:1px solid var(--line)"><b>${esc(canal.nome)} · treino</b><span class="spacer"></span><button class="btn sm" id="novo">Novo cliente</button></div>
      <div class="msgs" id="tmsgs" style="padding:14px"></div>
      <form class="row" id="tf" style="padding:10px;border-top:1px solid var(--line)"><input class="input" id="tx" style="flex:1" placeholder="Escreva como se fosse o cliente" autocomplete="off" aria-label="Mensagem do cliente"><button type="button" class="btn" id="mic" aria-label="Gravar áudio">🎤</button><button class="btn primary" id="env">Enviar</button></form></div>
      <p class="small muted" style="max-width:560px">Mensagens do simulador não chegam a clientes. As conversas ficam também no Atendimento, com a nota do que ${esc(canal.nome)} passou para a equipe.</p>`;
    biblioteca(Z.$('#libzd',body),canal);
    Z.$$('[data-ag]', body).forEach(b => b.onclick = () => { escolhido = +b.dataset.ag; ia(body); });
    const box = Z.$('#tmsgs', body);
    const vazio = () => { box.innerHTML = `<div class="msg system">${canal.nome === 'Mayara' ? 'Pergunte preço, prazo, tecido, endereço.' : 'Pergunte sobre desconto na conta de luz, Telecom ou o Summit.'} Escreva ou grave um áudio no 🎤.</div>`; };
    vazio();
    const desenhar = (msgs) => {
      const fim = msgs.at(-1), humano = msgs.some(m => m.direction === 'note');
      const t = Date.now() - desde, espera = fim?.direction === 'in' && !humano && t > 12000 && t < 120000;
      const chave = msgs.length + '|' + espera + '|' + msgs.map(m => (m.body || '').length).join(); if (chave === ultimo) return; ultimo = chave;
      box.innerHTML = msgs.map(m => m.direction === 'system' ? `<div class="msg system">${esc(m.body)}</div>`
        : `<div class="msg ${m.direction === 'in' ? 'out' : m.direction === 'note' ? 'note' : 'in'}"><div class="author">${m.direction === 'in' ? 'Cliente' : m.direction === 'note' ? 'Aviso para a equipe' : canal.nome}</div>${m.type === 'audio' && m.media_url ? `<audio src="${esc(Z.midia(m.media_url))}" controls preload="none" style="max-width:100%"></audio>` : m.type === 'image' && m.media_url ? `<a href="${esc(Z.midia(m.media_url))}" target="_blank" rel="noopener"><img src="${esc(Z.midia(m.media_url))}" alt="Imagem enviada"></a>` : ''}<span class="txt">${m.type === 'audio' ? '<small class="muted">Transcrição: </small>' : ''}${esc(m.body || (m.type === 'audio' ? 'transcrevendo…' : '')).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')}</span></div>`).join('')
        + (espera ? `<div class="msg system">${esc(canal.nome)} está respondendo…</div>` : '')
        + (humano ? '<div class="msg system">A partir daqui a equipe assume. Toque em Novo cliente para outro teste.</div>' : '');
      box.scrollTop = box.scrollHeight;
      box.querySelectorAll('img').forEach(i => { i.onload = () => { box.scrollTop = box.scrollHeight; }; });
    };
    const ler = async () => { const id = conv; if (!id) return; const m = await Z.api(`/conversations/${id}/messages`); if (id === conv) desenhar(m); };
    const relogio = setInterval(() => { if (!document.body.contains(box)) return clearInterval(relogio); ler().catch(() => {}); }, 1500);
    // Gravar como cliente: toca em 🎤, fala, toca em ⏹ para enviar.
    let rec = null, cancelar = false;
    const mic = Z.$('#mic', body), tx0 = Z.$('#tx', body), env = Z.$('#env', body);
    const parado = () => { rec = null; mic.textContent = '🎤'; mic.setAttribute('aria-label', 'Gravar áudio'); tx0.disabled = env.disabled = false; tx0.placeholder = 'Escreva como se fosse o cliente'; };
    mic.onclick = Z.guard(async () => {
      if (rec) return rec.stop();
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Este navegador não grava áudio.');
      let som; try { som = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { throw new Error('Libere o microfone para gravar.'); }
      const tipo = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t));
      const pedacos = [], f = fone; cancelar = false;
      rec = new MediaRecorder(som, tipo ? { mimeType: tipo } : undefined);
      const inicio = Date.now(), rel = setInterval(() => {
        const s = Math.floor((Date.now() - inicio) / 1000); tx0.placeholder = `Gravando… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (toque em ⏹ para enviar)`;
        if (!document.body.contains(box)) { cancelar = true; rec?.stop(); } else if (s >= 120) rec?.stop();
      }, 300);
      rec.ondataavailable = (e) => e.data.size && pedacos.push(e.data);
      rec.onstop = Z.guard(async () => {
        clearInterval(rel); som.getTracks().forEach(t => t.stop());
        const mime = rec?.mimeType || tipo || 'audio/webm'; parado();
        if (cancelar || f !== fone || !pedacos.length) return;
        Z.toast('Enviando áudio…');
        const audio = await new Promise((ok, no) => { const l = new FileReader(); l.onload = () => ok(l.result.split(',')[1]); l.onerror = no; l.readAsDataURL(new Blob(pedacos, { type: mime })); });
        const r = await fetch(Z.API.replace('/zapdesk-api/api', '/zapdesk-ia/treino-audio'), { method: 'POST', headers: { Authorization: 'Bearer ' + Z.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ audio, mime, fone: f, nome: 'Cliente Treino', canal: canal.id }) });
        const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Não foi possível enviar o áudio.');
        if (f === fone) { desde = Date.now(); conv = d.conversation.id; await ler(); }
      });
      rec.start(); mic.textContent = '⏹'; mic.setAttribute('aria-label', 'Parar e enviar'); tx0.disabled = env.disabled = true;
    });
    Z.$('#novo', body).onclick = () => { cancelar = true; rec?.stop(); novo(); vazio(); Z.$('#tx', body).focus(); };
    Z.$('#tf', body).onsubmit = Z.guard(async (e) => {
      e.preventDefault(); const tx = Z.$('#tx', body), t = tx.value.trim(); if (!t) return;
      tx.value = ''; desde = Date.now(); const f = fone;
      try { const r = await Z.api('/simulate/inbound', { body: { channelId: canal.id, name: 'Cliente Treino', from: f, body: t } }); if (f === fone) { conv = r.conversation?.id || null; await ler(); } }
      catch (err) { tx.value = t; throw err; }
    });
  }

function biblioteca(root,canal){
 const $=s=>root.querySelector(s),call=async(op,params={})=>{const r=await fetch(Z.API.replace('/zapdesk-api/api','/zapdesk-ia/biblioteca'),{method:'POST',headers:{Authorization:'Bearer '+Z.token,'Content-Type':'application/json'},body:JSON.stringify({canal:canal.id,op,...params})});const j=await r.json();if(!r.ok)throw Error(j.erro||'Falha de acesso');return j};
 let docs=[],current=null,busy=false;
 root.innerHTML=`<summary style="cursor:pointer;font-weight:650">Biblioteca de conhecimento · ${esc(canal.nome)}</summary><section style="display:grid;gap:10px;padding-top:12px"><style>#libzd [hidden]{display:none!important}#libzd input:not([type=file]){min-width:0}#libzd .librow{display:flex;gap:6px;flex-wrap:wrap;align-items:center}#libzd pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow:auto;font:inherit}#libzd section>*{min-width:0}#libzd .input{max-width:100%}</style>
 <div class="small muted">Somente materiais aprovados e dentro da validade entram nas respostas. Salve uma nova versão usando o mesmo título.</div>
 <div class="librow"><button class="btn sm" data-op="novo">Novo material</button><button class="btn sm" data-op="sugestoes">Respostas da equipe</button><button class="btn sm" data-op="lacunas">Lacunas</button></div>
 <div id="lista"></div><div id="ideias"></div>
 <label>Título ou referência<input class="input" id="titulo" maxlength="120" placeholder="Ex. Planos de dezembro"></label>
 <input id="arquivo" type="file" accept=".pdf,.txt,.md,.csv,.docx,.xlsx,.jpg,.jpeg,.webp,.png,.mp3,.mp4,.ogg,.wav,.m4a">
 <div class="small muted">TXT, CSV, MD, DOCX e XLSX têm leitura local. PDF, imagem, áudio ou vídeo de até 15 MB usam Gemini após confirmação. Remova dados pessoais. Salva-se o texto revisado. Para links, cole a fonte junto com o conteúdo.</div>
 <button class="btn" data-op="extrair">Ler arquivo selecionado</button>
 <textarea class="input" id="texto" rows="8" maxlength="80000" placeholder="Cole o conteúdo ou revise a extração antes de salvar." aria-label="Conteúdo revisado"></textarea>
 <div class="librow"><label>Válido até <input id="validade" type="date"></label><label>Prioridade <select id="prioridade"><option value="1">Baixa</option><option value="2" selected>Normal</option><option value="3">Alta</option></select></label></div>
 <div id="aviso" class="small" role="status"></div>
 <div class="librow"><button class="btn primary" data-op="salvar">Salvar rascunho</button><button class="btn" data-op="aprovar" hidden>Aprovar versão</button><button class="btn" data-op="arquivar" hidden>Arquivar</button></div>
 <div class="librow"><input class="input" style="flex:1" id="qkb" placeholder="Teste uma pergunta" aria-label="Pergunta de teste"><button class="btn sm" data-op="testar" hidden>Testar versão</button><button class="btn sm" data-op="buscar">Buscar nas aprovadas</button></div><pre id="hits"></pre></section>`;
 const msg=s=>$('#aviso').textContent=s;
 const listar=async()=>{docs=(await call('listar')).docs;$('#lista').innerHTML=docs.length?`<div style="max-height:210px;overflow:auto">${docs.map(d=>`<button class="btn sm" style="display:block;width:100%;text-align:left;white-space:normal;height:auto;margin:4px 0" data-op="abrir" data-id="${Number(d.id)}">${esc(d.titulo)} · v${d.versao} · ${esc(d.estado)} ${d.validade?' · até '+esc(d.validade):''}</button>`).join('')}</div>`:'Nenhum material salvo.'};
 function edit(d={}){current=d.id?d:null;$('#titulo').value=d.titulo||'';$('#texto').value=d.texto||'';$('#validade').value=d.vence||'';$('#prioridade').value=d.prioridade||2;$('#arquivo').value='';$('#hits').textContent='';$('[data-op=aprovar]').hidden=d.estado!=='rascunho';$('[data-op=arquivar]').hidden=!current||d.estado==='arquivado';$('[data-op=testar]').hidden=!current;msg(current?'Versão '+d.versao+' · '+d.estado:'Novo rascunho')}
 async function office(f){const a=new DataView(await f.arrayBuffer()),dec=new TextDecoder(),u=i=>a.getUint16(i,true),n=i=>a.getUint32(i,true);let end=a.byteLength-22;while(end>0&&n(end)!==0x06054b50)end--;if(!end)throw Error('Documento inválido');let pos=n(end+16),map={},total=0;for(let i=0;i<u(end+10);i++){let name=dec.decode(new Uint8Array(a.buffer,pos+46,u(pos+28))),offset=n(pos+42),size=n(pos+20),method=u(pos+10);pos+=46+u(pos+28)+u(pos+30)+u(pos+32);if(!/^(word\/document|xl\/sharedStrings|xl\/worksheets\/sheet\d+)\.xml$/.test(name))continue;let start=offset+30+u(offset+26)+u(offset+28),st=new Blob([a.buffer.slice(start,start+size)]).stream();if(method===8)st=st.pipeThrough(new DecompressionStream('deflate-raw'));const reader=st.getReader(),chunks=[];while(true){const {done,value}=await reader.read();if(done)break;if((total+=value.length)>16000000){await reader.cancel();throw Error('Divida o documento em partes menores.')}chunks.push(value)}map[name]=new DOMParser().parseFromString(await new Blob(chunks).text(),'application/xml')}
 const nodes=(el,k)=>el?[...el.getElementsByTagNameNS('*',k)]:[];
 if(map['word/document.xml'])return nodes(map['word/document.xml'],'p').map(p=>nodes(p,'t').map(x=>x.textContent).join('')).join('\n');
 const strings=nodes(map['xl/sharedStrings.xml'],'si').map(x=>x.textContent);return Object.keys(map).filter(k=>k.includes('worksheets')).map(k=>k+'\n'+nodes(map[k],'row').map(r=>nodes(r,'c').map(c=>{const v=nodes(c,'v')[0]?.textContent||'';return c.getAttribute('r')+'='+(c.getAttribute('t')==='s'?strings[+v]:c.getAttribute('t')==='inlineStr'?c.textContent:v)}).join(' | ')).join('\n')).join('\n')}
 const fields=()=>({titulo:$('#titulo').value.trim(),texto:$('#texto').value.trim(),validade:$('#validade').value,prioridade:+$('#prioridade').value});
 const dirty=()=>{const f=fields();return current?f.texto!==current.texto||f.titulo!==current.titulo||f.validade!==(current.vence||'')||f.prioridade!==current.prioridade:!!(f.texto||f.titulo)};
 async function act(btn){const op=btn.dataset.op,id=current?.id,q=$('#qkb').value.trim();if(['abrir','novo','usar','extrair'].includes(op)&&dirty()&&!confirm('Descartar as alterações não salvas?'))return;
 if(op==='novo')return edit();
 if(op==='abrir')return edit(await call(op,{id:+btn.dataset.id}));
 if(op==='extrair'){const f=$('#arquivo').files[0];if(!f||f.size>15000000)throw Error('Selecione um arquivo de até 15 MB.');let texto;if(/\.(txt|md|csv)$/i.test(f.name))texto=await f.text();else if(/\.(docx|xlsx)$/i.test(f.name))texto=await office(f);else {if(!confirm('Enviar este arquivo ao Gemini para extração? Pode consumir cota ou gerar custo conforme o plano.'))return;const data=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result.split(',')[1]);r.onerror=no;r.readAsDataURL(f)});texto=(await call(op,{mime:f.type,data})).texto}
 if(!texto?.trim()||texto.length>80000)throw Error('Sem texto legível ou acima de 80 mil caracteres. Divida o arquivo.');edit({titulo:f.name.slice(0,120),texto});msg('Confira o conteúdo completo, especialmente números, datas e tabelas.');return}
 if(op==='salvar'){const f=fields();if(!f.titulo||!f.texto)throw Error('Informe título e conteúdo.');const d=await call(op,f);await listar();edit(await call('abrir',d));msg('Rascunho salvo. Revise e teste antes de aprovar.');return}
 if(['aprovar','arquivar','testar'].includes(op)&&dirty())throw Error('Salve as mudanças como nova versão primeiro.');
 if(op==='aprovar'||op==='arquivar'){if(op==='aprovar'){const old=docs.find(d=>d.titulo===current.titulo&&d.estado==='aprovado');if(old){const prev=await call('abrir',{id:old.id});const nums=s=>s.match(/\d+(?:[.,:/]\d+)*%?/g)||[];const diff=nums(prev.texto).filter(x=>!nums(current.texto).includes(x));if(!confirm(`A versão ${old.versao} será arquivada. Valores anteriores ausentes na nova versão: ${diff.slice(0,15).join(', ')||'nenhum identificado'}. Conferiu as mudanças?`))return}}
 if(!confirm(`${op==='aprovar'?'Publicar para atendimento real':'Arquivar'} “${current.titulo}” v${current.versao} de ${canal.nome}?`))return;await call(op,{id});await listar();edit(await call('abrir',{id}));return}
 if(op==='testar'||op==='buscar'){if(!q)throw Error('Digite uma pergunta.');const {hits}=await call(op,{id,q});$('#hits').textContent=hits.map(h=>h.fonte+'\n'+h.text).join('\n\n')||'Nenhum trecho correspondente.';return}
 if(op==='usar')return edit({texto:btn.previousElementSibling.textContent});
 if(op==='sugestoes'||op==='lacunas'){const {rows}=await call(op);$('#ideias').innerHTML=rows.map(x=>x.trecho?`<div><pre>${esc(x.trecho)}</pre><button class="btn sm" data-op="usar">Editar como rascunho</button><button class="btn sm" data-op="ocultar">Descartar da tela</button></div>`:`<p>${esc(x.motivo||'Revisão humana')} · ${x.n}</p>`).join('')||'Sem registros disponíveis.';return}
 if(op==='ocultar')btn.parentElement.remove()}
 root.ontoggle=()=>{if(root.open)listar().catch(e=>msg(e.message))};root.onclick=async e=>{const b=e.target.closest('[data-op]');if(!b||b.hidden||busy)return;e.preventDefault();busy=true;b.disabled=true;try{await act(b)}catch(err){msg(err.message)}finally{busy=false;b.disabled=false}}}
  function simpleList(body, { rows, cols, hint, add, edit, del }) {
    body.innerHTML = `<div class="row" style="margin-bottom:12px"><span class="muted small">${hint}</span><span class="spacer"></span><button class="btn primary" id="add">Adicionar</button></div>
      <div class="card"><table class="t"><tbody>${rows.map((r, i) => `<tr><td>${cols(r)}</td><td style="width:1%;white-space:nowrap">
        ${edit ? `<button class="btn sm" data-edit="${i}">Editar</button>` : ''} ${del ? `<button class="btn sm danger ghost" data-del="${i}">Excluir</button>` : ''}</td></tr>`).join('')
        || '<tr><td class="empty">Nada cadastrado ainda.</td></tr>'}</tbody></table></div>`;
    Z.$('#add', body).onclick = Z.guard(add);
    Z.$$('[data-edit]', body).forEach(b => b.onclick = Z.guard(() => edit(rows[+b.dataset.edit])));
    Z.$$('[data-del]', body).forEach(b => b.onclick = Z.guard(() => del(rows[+b.dataset.del])));
  }

  Z.views.mayara = { mount(r) { r.innerHTML = '<div class="page"><div class="pagehead"><h1>Atendentes de IA</h1></div><p class="small muted">O simulador é separado do atendimento real. A biblioteca publicada orienta ambos.</p><div id="mbody"></div></div>'; ia(Z.$('#mbody', r)); }, unmount() {} };
  return { mount, unmount() {} };
})();
