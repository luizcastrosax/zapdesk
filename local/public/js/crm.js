// CRM: funil em kanban, oportunidades, linha do tempo da negociação e follow-ups.
Z.views.crm = (() => {
  const S = { pipelines: [], pipeline: null, deals: [], q: '', owner: '' };
  const { esc } = Z;
  let root, off;

  function mount(r, params) {
    root = r;
    root.innerHTML = `<div class="page">
      <div class="pagehead"><h1>Funil de vendas</h1>
        <select class="input" id="pipe" style="max-width:200px" aria-label="Funil"></select>
        <input class="input" id="q" placeholder="Buscar oportunidade ou cliente" style="max-width:240px" aria-label="Buscar">
        ${Z.can('crm.ver_todos') ? `<select class="input" id="owner" style="max-width:180px" aria-label="Vendedor">${Z.options(Z.lookups.users, '', 'name', 'Todos os vendedores')}</select>` : ''}
        <button class="btn primary" id="new">Nova oportunidade</button>
      </div>
      <div class="row wrap small muted" id="sum" style="margin:-6px 0 12px"></div>
      <div class="kanban" id="kb"></div></div>`;
    Z.$('#new', root).onclick = () => newDealDialog({}, load);
    let t; Z.$('#q', root).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value; load(); }, 250); };
    Z.$('#owner', root)?.addEventListener('change', (e) => { S.owner = e.target.value; load(); });
    Z.$('#pipe', root).onchange = (e) => { S.pipeline = S.pipelines.find(p => p.id === +e.target.value); load(); };
    off = Z.on('deal:update', () => load());
    init(params.id);
  }

  async function init(openId) {
    S.pipelines = await Z.api('/pipelines');
    S.pipeline = S.pipelines[0];
    Z.$('#pipe', root).innerHTML = Z.options(S.pipelines, S.pipeline?.id);
    await load();
    if (openId) dealDrawer(+openId);
  }

  async function load() {
    if (!S.pipeline) return;
    S.deals = await Z.api(`/deals?pipeline=${S.pipeline.id}&q=${encodeURIComponent(S.q)}&owner=${S.owner}`).catch(e => (Z.toast(e.message, 'err'), []));
    const open = S.deals.filter(d => d.status === 'open');
    const weighted = open.reduce((a, d) => a + d.value_cents * d.probability / 100, 0);
    Z.$('#sum', root).innerHTML = `<span>${open.length} em aberto · ${Z.money(open.reduce((a, d) => a + d.value_cents, 0))}</span><span>· previsão ponderada ${Z.money(weighted)}</span>`;
    const kb = Z.$('#kb', root);
    kb.innerHTML = S.pipeline.stages.map(st => {
      const ds = S.deals.filter(d => d.stage_id === st.id);
      return `<div class="col ${st.kind}" data-stage="${st.id}">
        <header><b><span>${esc(st.name)}</span><span class="muted">${ds.length}</span></b>
          <span class="muted">${Z.money(ds.reduce((a, d) => a + d.value_cents, 0))}${st.kind === 'open' ? ` · ${st.probability}%` : ''}</span></header>
        <div class="cards">${ds.map(card).join('')}</div></div>`;
    }).join('');
    Z.$$('.deal', kb).forEach(el => {
      el.onclick = () => dealDrawer(+el.dataset.id);
      el.ondragstart = (e) => { e.dataTransfer.setData('text/plain', el.dataset.id); el.classList.add('dragging'); };
      el.ondragend = () => el.classList.remove('dragging');
    });
    Z.$$('.col', kb).forEach(col => {
      col.ondragover = (e) => { e.preventDefault(); col.classList.add('drop'); };
      col.ondragleave = () => col.classList.remove('drop');
      col.ondrop = (e) => { e.preventDefault(); col.classList.remove('drop'); move(+e.dataTransfer.getData('text/plain'), +col.dataset.stage); };
    });
  }

  function card(d) {
    const late = d.next_followup && Z.date(d.next_followup) < new Date();
    return `<div class="deal" draggable="true" data-id="${d.id}" tabindex="0">
      <b>${esc(d.title)}</b><span class="val">${Z.money(d.value_cents)}</span>
      <span class="small muted">${esc(d.contact_name || 'Sem contato')}${d.owner_name ? ' · ' + esc(d.owner_name.split(' ')[0]) : ''}</span>
      ${d.next_followup ? `<span class="small ${late ? 'late' : 'muted'}">${late ? 'Follow-up atrasado' : 'Próximo follow-up'}: ${Z.fmtDateTime(d.next_followup)}</span>` : ''}
      ${d.expected_close ? `<span class="small muted">Previsão: ${new Date(d.expected_close + 'T12:00').toLocaleDateString('pt-BR')}</span>` : ''}
    </div>`;
  }

  const move = Z.guard(async (dealId, stageId) => {
    const d = S.deals.find(x => x.id === dealId);
    if (!d || d.stage_id === stageId) return;
    const st = S.pipeline.stages.find(s => s.id === stageId);
    let lostReason;
    if (st.kind === 'lost') { lostReason = await Z.prompt('Por que a negociação foi perdida?', { label: 'Motivo', okLabel: 'Marcar como perdida' }); if (!lostReason) return; }
    await Z.api(`/deals/${dealId}/move`, { body: { stageId, lostReason } });
    if (st.kind === 'won') Z.toast(`Negócio ganho: ${d.title} (${Z.money(d.value_cents)})`);
    load();
  });

  async function dealDrawer(id) {
    const d = await Z.api('/deals/' + id).catch(e => Z.toast(e.message, 'err'));
    if (!d) return;
    const stages = S.pipelines.find(p => p.id === d.pipeline_id)?.stages || [];
    const KIND = { note: 'Nota', call: 'Ligação', meeting: 'Reunião', email: 'E-mail', stage: 'Etapa', value: 'Valor', status: 'Registro' };
    const dr = Z.overlay(`<header><h2>${esc(d.title)}</h2>${Z.closeBtn}</header>
      <div class="kv"><span>Valor</span><span><b>${Z.money(d.value_cents)}</b></span><span>Etapa</span><span>${esc(d.stage_name)} (${d.probability}%)</span>
        <span>Cliente</span><span>${esc(d.contact_name || '—')} ${d.wa_id ? `· ${esc(Z.phone(d.wa_id))}` : ''}</span><span>Responsável</span><span>${esc(d.owner_name || '—')}</span>
        <span>Previsão</span><span>${d.expected_close ? new Date(d.expected_close + 'T12:00').toLocaleDateString('pt-BR') : '—'}</span>
        ${d.lost_reason ? `<span>Motivo da perda</span><span>${esc(d.lost_reason)}</span>` : ''}</div>
      <div class="row wrap"><select class="input" id="stage" style="max-width:220px" aria-label="Mover para etapa">${Z.options(stages, d.stage_id)}</select>
        <button class="btn" id="edit">Editar</button><button class="btn" id="fu">Agendar follow-up</button>
        ${d.contact_id ? '<button class="btn" id="chat">Conversar no WhatsApp</button>' : ''}
        ${Z.can('crm.ver_todos') ? '<button class="btn danger ghost" id="del">Excluir</button>' : ''}</div>
      <h3>Follow-ups</h3>
      <div class="stack">${d.followups.map(f => `<label class="row small"><input type="checkbox" data-fu="${f.id}" ${f.done ? 'checked' : ''}>
        <span style="${!f.done && Z.date(f.due_at) < new Date() ? 'color:var(--red)' : ''}">${esc(f.title)} · ${Z.fmtDateTime(f.due_at)} · ${esc(f.owner_name || '')}</span></label>`).join('') || '<span class="muted small">Nenhum agendado.</span>'}</div>
      <h3>Registrar atividade</h3>
      <div class="row"><select class="input" id="ek" style="max-width:130px" aria-label="Tipo"><option value="note">Nota</option><option value="call">Ligação</option><option value="meeting">Reunião</option><option value="email">E-mail</option></select>
        <input class="input" id="eb" placeholder="O que foi tratado?"><button class="btn primary" id="eadd">Registrar</button></div>
      <h3>Linha do tempo</h3>
      <div class="timeline">${d.events.map(e => `<div class="ev ${e.kind}"><div class="small muted">${KIND[e.kind] || e.kind} · ${esc(e.user_name || 'Sistema')} · ${Z.fmtDateTime(e.created_at)}</div>${esc(e.body)}</div>`).join('')}</div>`);
    const refresh = () => { dr.close(); dealDrawer(id); load(); };
    dr.el.querySelector('#stage').onchange = (e) => { move(d.id, +e.target.value).then(() => setTimeout(refresh, 300)); };
    dr.el.querySelector('#edit').onclick = () => { dr.close(); newDealDialog(d, () => dealDrawer(id)); };
    dr.el.querySelector('#fu').onclick = () => followupDialog({ dealId: d.id }, refresh);
    dr.el.querySelector('#chat')?.addEventListener('click', Z.guard(async () => {
      const ch = Z.lookups.channels.find(c => c.active);
      const conv = await Z.api(`/contacts/${d.contact_id}/start`, { body: { channelId: ch.id } });
      dr.close(); location.hash = '#/inbox/' + conv.id;
    }));
    dr.el.querySelector('#del')?.addEventListener('click', Z.guard(async () => {
      if (!(await Z.confirm(`Excluir "${d.title}"?`, 'Excluir'))) return;
      await Z.api('/deals/' + d.id, { method: 'DELETE' }); dr.close(); load();
    }));
    Z.$$('[data-fu]', dr.el).forEach(cb => cb.onchange = Z.guard(async () => { await Z.api(`/followups/${cb.dataset.fu}/done`, { body: { done: cb.checked } }); refresh(); }));
    const add = Z.guard(async () => {
      const body = dr.el.querySelector('#eb').value.trim(); if (!body) return;
      await Z.api(`/deals/${d.id}/events`, { body: { kind: dr.el.querySelector('#ek').value, body } }); refresh();
    });
    dr.el.querySelector('#eadd').onclick = add;
    dr.el.querySelector('#eb').onkeydown = (e) => e.key === 'Enter' && add();
  }

  // Campo de contato com busca (datalist).
  function contactPicker(id, name) {
    return `<label class="field">Cliente<input class="input" list="cl" id="cpick" value="${esc(name || '')}" data-id="${id || ''}" placeholder="Digite nome ou telefone" autocomplete="off"><datalist id="cl"></datalist></label>`;
  }
  function bindPicker(el) {
    const inp = el.querySelector('#cpick'); const dl = el.querySelector('#cl'); let rows = [];
    let t; inp.oninput = () => {
      const hit = rows.find(r => `${r.name || ''} · ${Z.phone(r.wa_id)}` === inp.value);
      if (hit) { inp.dataset.id = hit.id; return; }
      inp.dataset.id = '';
      clearTimeout(t); t = setTimeout(async () => {
        rows = (await Z.api(`/contacts?limit=15&q=${encodeURIComponent(inp.value)}`)).rows;
        dl.innerHTML = rows.map(r => `<option value="${esc(`${r.name || ''} · ${Z.phone(r.wa_id)}`)}">`).join('');
      }, 200);
    };
  }

  function newDealDialog(d = {}, done) {
    const isEdit = !!d.id;
    const m = Z.overlay(`<header><h2>${isEdit ? 'Editar oportunidade' : 'Nova oportunidade'}</h2>${Z.closeBtn}</header>
      <form class="stack" id="f">
        <label class="field">Título<input class="input" name="title" required value="${esc(d.title || '')}" placeholder="Ex.: Pedido 200 peças coleção verão"></label>
        ${contactPicker(d.contact_id || d.contactId, d.contact_name)}
        <div class="grid2"><label class="field">Valor (R$)<input class="input" name="value" type="number" step="0.01" min="0" value="${d.value_cents != null ? d.value_cents / 100 : ''}"></label>
          <label class="field">Previsão de fechamento<input class="input" name="expectedClose" type="date" value="${esc(d.expected_close || '')}"></label></div>
        <label class="field">Responsável<select class="input" name="ownerId">${Z.options(Z.lookups.users.filter(u => u.active), d.owner_id || Z.me.id)}</select></label>
        <div class="row"><span class="spacer"></span><button class="btn primary">${isEdit ? 'Salvar alterações' : 'Criar oportunidade'}</button></div>
      </form>`, { center: true });
    bindPicker(m.el);
    m.el.querySelector('#f').onsubmit = Z.guard(async (e) => {
      e.preventDefault(); const f = e.target;
      const body = { title: f.title.value, value: f.value.value || 0, expectedClose: f.expectedClose.value || null, ownerId: +f.ownerId.value,
        contactId: +m.el.querySelector('#cpick').dataset.id || null, pipelineId: S.pipeline?.id };
      if (isEdit) await Z.api('/deals/' + d.id, { method: 'PUT', body });
      else await Z.api('/deals', { body });
      m.close(); Z.toast(isEdit ? 'Oportunidade atualizada.' : 'Oportunidade criada no funil.'); done?.();
    });
  }

  function followupDialog({ contactId, dealId } = {}, done) {
    const def = new Date(Date.now() + 864e5); def.setHours(9, 0, 0, 0);
    const local = new Date(def - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const m = Z.overlay(`<header><h2>Agendar follow-up</h2>${Z.closeBtn}</header>
      <form class="stack" id="f">
        <label class="field">O que fazer<input class="input" name="title" required placeholder="Ex.: Ligar para confirmar o pedido"></label>
        <label class="field">Quando<input class="input" type="datetime-local" name="due" value="${local}" required></label>
        <label class="field">Responsável<select class="input" name="owner">${Z.options(Z.lookups.users.filter(u => u.active), Z.me.id)}</select></label>
        <p class="small muted" style="margin:0">O responsável recebe um alerta no painel quando o horário chegar.</p>
        <div class="row"><span class="spacer"></span><button class="btn primary">Agendar follow-up</button></div></form>`, { center: true });
    m.el.querySelector('#f').onsubmit = Z.guard(async (e) => {
      e.preventDefault(); const f = e.target;
      await Z.api('/followups', { body: { title: f.title.value, dueAt: new Date(f.due.value).toISOString(), ownerId: +f.owner.value, contactId, dealId } });
      m.close(); Z.toast('Follow-up agendado.'); done?.();
    });
  }

  return { mount, unmount() { off?.(); }, newDealDialog, followupDialog };
})();

// Agenda: follow-ups e mensagens agendadas em uma tela só.
Z.views.agenda = (() => {
  const { esc } = Z;
  let root, tab = 'followups', all = false;
  function mount(r) {
    root = r;
    root.innerHTML = `<div class="page"><div class="pagehead"><h1>Agenda</h1>
      ${Z.can('crm.ver_todos') ? '<label class="row small"><input type="checkbox" id="all"> Toda a equipe</label>' : ''}
      ${Z.can('crm.usar') ? '<button class="btn primary" id="newfu">Novo follow-up</button>' : ''}</div>
      <div class="subtabs">${Z.can('crm.usar') ? '<button data-t="followups">Follow-ups</button>' : ''}<button data-t="scheduled">Mensagens agendadas</button></div>
      <div id="body"></div></div>`;
    if (!Z.can('crm.usar')) tab = 'scheduled';
    Z.$$('[data-t]', root).forEach(b => b.onclick = () => { tab = b.dataset.t; load(); });
    Z.$('#all', root)?.addEventListener('change', (e) => { all = e.target.checked; load(); });
    Z.$('#newfu', root)?.addEventListener('click', () => Z.views.crm.followupDialog({}, load));
    load();
  }
  async function load() {
    Z.$$('[data-t]', root).forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    const body = Z.$('#body', root);
    try {
      if (tab === 'followups') {
        const rows = await Z.api('/followups' + (all ? '?all=1' : ''));
        const now = new Date();
        body.innerHTML = rows.length ? `<div class="card"><table class="t"><thead><tr><th></th><th>Tarefa</th><th>Quando</th><th class="hide-m">Cliente</th><th class="hide-m">Oportunidade</th>${all ? '<th>Responsável</th>' : ''}</tr></thead><tbody>
          ${rows.map(f => { const late = Z.date(f.due_at) < now; return `<tr><td><input type="checkbox" data-done="${f.id}" aria-label="Concluir"></td><td><b>${esc(f.title)}</b></td>
            <td style="${late ? 'color:var(--red);font-weight:600' : ''}">${late ? 'Atrasado · ' : ''}${Z.fmtDateTime(f.due_at)}</td>
            <td class="hide-m">${esc(f.contact_name || '—')}</td><td class="hide-m">${f.deal_id ? `<a href="#/crm/${f.deal_id}">${esc(f.deal_title)}</a>` : '—'}</td>${all ? `<td>${esc(f.owner_name || '')}</td>` : ''}</tr>`; }).join('')}
          </tbody></table></div>` : '<div class="empty card"><strong>Nada pendente</strong>Agende follow-ups a partir de um contato, de uma conversa ou de uma oportunidade.</div>';
        Z.$$('[data-done]', body).forEach(cb => cb.onchange = Z.guard(async () => { await Z.api(`/followups/${cb.dataset.done}/done`, { body: {} }); Z.toast('Follow-up concluído.'); load(); }));
      } else {
        const rows = await Z.api('/scheduled');
        const ST = { pending: 'Aguardando', sent: 'Enviada', failed: 'Falhou', canceled: 'Cancelada' };
        body.innerHTML = rows.length ? `<div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th>Envio</th><th>Para</th><th>Mensagem</th><th>Status</th><th class="hide-m">Criada por</th><th></th></tr></thead><tbody>
          ${rows.map(s => `<tr><td>${Z.fmtDateTime(s.send_at)}</td><td><a href="#/inbox/${s.conversation_id}">${esc(s.contact_name || Z.phone(s.wa_id))}</a></td>
            <td>${s.template_name ? `<span class="chip">template ${esc(s.template_name)}</span>` : esc((s.body || '').slice(0, 80))}</td>
            <td title="${esc(s.error || '')}" style="${s.status === 'failed' ? 'color:var(--red)' : ''}">${ST[s.status]}</td><td class="hide-m">${esc(s.author_name || '')}</td>
            <td>${s.status === 'pending' ? `<button class="btn sm" data-cancel="${s.id}">Cancelar envio</button>` : ''}</td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty card"><strong>Nenhuma mensagem agendada</strong>Abra uma conversa e use o botão Agendar.</div>';
        Z.$$('[data-cancel]', body).forEach(b => b.onclick = Z.guard(async () => { await Z.api('/scheduled/' + b.dataset.cancel, { method: 'DELETE' }); load(); }));
      }
    } catch (e) { Z.toast(e.message, 'err'); }
  }
  return { mount, unmount() {} };
})();
