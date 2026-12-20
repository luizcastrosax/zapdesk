// Gestão de contatos: lista filtrável, etiquetas, importação e exportação.
Z.views.contacts = (() => {
  const S = { q: '', tag: '', offset: 0, data: { rows: [], total: 0 } };
  const { esc } = Z;
  let root;

  function mount(r) {
    root = r;
    root.innerHTML = `<div class="page">
      <div class="pagehead"><h1>Contatos</h1>
        <input class="input" id="q" placeholder="Buscar nome, telefone, e-mail ou empresa" style="max-width:300px" aria-label="Buscar contatos">
        <select class="input" id="tag" style="max-width:190px" aria-label="Filtrar por etiqueta">${Z.options(Z.lookups.tags, '', 'name', 'Todas as etiquetas')}</select>
        ${Z.can('contatos.exportar') ? '<button class="btn" id="exp">Exportar CSV</button>' : ''}
        ${Z.can('contatos.editar') ? '<button class="btn" id="imp">Importar CSV</button><button class="btn primary" id="new">Novo contato</button>' : ''}
      </div>
      <div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th>Contato</th><th>Telefone</th><th class="hide-m">Empresa</th><th>Etiquetas</th><th class="hide-m">Atendimentos</th><th class="hide-m">Último contato</th></tr></thead><tbody id="rows"></tbody></table></div>
      <div class="row" style="margin-top:12px"><span class="muted small" id="total"></span><span class="spacer"></span>
        <button class="btn sm" id="prev">Anterior</button><button class="btn sm" id="next">Próxima</button></div>
    </div>`;
    let t; Z.$('#q', root).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value; S.offset = 0; load(); }, 250); };
    Z.$('#tag', root).onchange = (e) => { S.tag = e.target.value; S.offset = 0; load(); };
    Z.$('#prev', root).onclick = () => { S.offset = Math.max(0, S.offset - 100); load(); };
    Z.$('#next', root).onclick = () => { if (S.offset + 100 < S.data.total) { S.offset += 100; load(); } };
    Z.$('#exp', root)?.addEventListener('click', () => Z.download(`/contacts/export?q=${encodeURIComponent(S.q)}&tag=${S.tag}`, 'contatos.csv'));
    Z.$('#imp', root)?.addEventListener('click', importDialog);
    Z.$('#new', root)?.addEventListener('click', () => editDialog(null, load));
    load();
  }

  async function load() {
    try { S.data = await Z.api(`/contacts?q=${encodeURIComponent(S.q)}&tag=${S.tag}&offset=${S.offset}`); } catch (e) { return Z.toast(e.message, 'err'); }
    const tb = Z.$('#rows', root);
    tb.innerHTML = S.data.rows.map(c => `<tr class="click" data-id="${c.id}">
      <td><div class="row">${Z.avatar(c.name || c.wa_id, c.wa_id)}<b>${esc(c.name || 'Sem nome')}</b>${c.blocked ? '<span class="chip" style="--c:var(--red)">Bloqueado</span>' : ''}</div></td>
      <td>${esc(Z.phone(c.wa_id))}</td><td class="hide-m">${esc(c.company || '')}</td>
      <td><div class="row wrap">${c.tags.map(t => Z.chip(t)).join('')}</div></td>
      <td class="hide-m">${c.conversations_count}</td><td class="hide-m">${Z.relTime(c.last_contact_at) || '—'}</td></tr>`).join('')
      || `<tr><td colspan="6"><div class="empty"><strong>Nenhum contato encontrado</strong>Cadastre um contato ou importe uma planilha CSV.</div></td></tr>`;
    Z.$('#total', root).textContent = `${S.data.total} contato(s) · mostrando ${S.data.total ? S.offset + 1 : 0}–${S.offset + S.data.rows.length}`;
    Z.$$('tr[data-id]', tb).forEach(tr => tr.onclick = () => detail(+tr.dataset.id));
  }

  async function detail(id) {
    const c = await Z.api('/contacts/' + id).catch(e => Z.toast(e.message, 'err'));
    if (!c) return;
    const d = Z.overlay(`<header>${Z.avatar(c.name || c.wa_id, c.wa_id)}<h2>${esc(c.name || 'Sem nome')}</h2>${Z.closeBtn}</header>
      <div class="kv"><span>WhatsApp</span><span>${esc(Z.phone(c.wa_id))}</span><span>E-mail</span><span>${esc(c.email || '—')}</span>
        <span>Empresa</span><span>${esc(c.company || '—')}</span><span>Cadastrado</span><span>${Z.fmtDate(c.created_at)}</span></div>
      <div class="row wrap">${c.tags.map(t => Z.chip(t)).join('')}</div>
      ${c.notes ? `<p style="white-space:pre-wrap;margin:0">${esc(c.notes)}</p>` : ''}
      <div class="row wrap"><button class="btn primary" id="start">Iniciar conversa</button>
        ${Z.can('contatos.editar') ? '<button class="btn" id="edit">Editar</button>' : ''}
        ${Z.can('crm.usar') ? '<button class="btn" id="deal">Nova oportunidade</button><button class="btn" id="fu">Follow-up</button>' : ''}</div>
      <h3>Atendimentos</h3>
      ${c.conversations.map(v => `<a href="#/inbox/${v.id}" data-close class="small">#${v.id} · ${Z.fmtDate(v.created_at)} · ${Z.STATUS[v.status]} · ${esc(v.channel_name)}${v.assignee_name ? ' · ' + esc(v.assignee_name) : ''}</a>`).join('') || '<span class="muted small">Nenhum ainda.</span>'}
      ${Z.can('crm.usar') ? `<h3>Oportunidades</h3>${c.deals.map(x => `<a href="#/crm/${x.id}" data-close class="small">${esc(x.title)} · ${Z.money(x.value_cents)} · ${esc(x.stage_name)}</a>`).join('') || '<span class="muted small">Nenhuma.</span>'}
      <h3>Follow-ups</h3>${c.followups.map(f => `<span class="small">${f.done ? '✓' : '○'} ${esc(f.title)} · ${Z.fmtDateTime(f.due_at)}</span>`).join('') || '<span class="muted small">Nenhum.</span>'}` : ''}`);
    d.el.querySelector('#start').onclick = () => { d.close(); startDialog(c); };
    d.el.querySelector('#edit')?.addEventListener('click', () => { d.close(); editDialog(c, load); });
    d.el.querySelector('#deal')?.addEventListener('click', () => { d.close(); Z.views.crm.newDealDialog({ contactId: c.id, title: c.name || '' }); });
    d.el.querySelector('#fu')?.addEventListener('click', () => { d.close(); Z.views.crm.followupDialog({ contactId: c.id }); });
  }

  function startDialog(c) {
    const chans = Z.lookups.channels.filter(x => x.active);
    const m = Z.overlay(`<header><h2>Iniciar conversa com ${esc(c.name || Z.phone(c.wa_id))}</h2>${Z.closeBtn}</header>
      <label class="field">Enviar pelo número<select class="input" id="ch">${Z.options(chans, chans[0]?.id, x => `${x.name} (${x.display_phone})`)}</select></label>
      <label class="field">Template aprovado<select class="input" id="tpl">${Z.options(Z.lookups.templates, '', 'name', 'Sem template (só abrir a conversa)')}</select></label>
      <p class="small muted" id="prev">Para falar primeiro com o cliente, o WhatsApp exige template aprovado.</p><div class="stack" id="params"></div>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Abrir conversa</button></div>`, { center: true });
    const sync = () => {
      const t = Z.lookups.templates.find(x => x.id === +m.el.querySelector('#tpl').value);
      m.el.querySelector('#prev').textContent = t ? t.preview : 'Para falar primeiro com o cliente, o WhatsApp exige template aprovado.';
      m.el.querySelector('#params').innerHTML = Array.from({ length: t?.params_count || 0 }, (_, i) =>
        `<label class="field">Variável {{${i + 1}}}<input class="input" data-p value="${i === 0 ? esc((c.name || '').split(' ')[0]) : ''}"></label>`).join('');
    };
    m.el.querySelector('#tpl').onchange = sync;
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const conv = await Z.api(`/contacts/${c.id}/start`, { body: { channelId: +m.el.querySelector('#ch').value, templateId: +m.el.querySelector('#tpl').value || null, params: Z.$$('[data-p]', m.el).map(i => i.value) } });
      m.close(); location.hash = '#/inbox/' + conv.id;
    });
  }

  function editDialog(c, done) {
    const isNew = !c;
    const ids = new Set((c?.tags || []).map(t => t.id));
    const m = Z.overlay(`<header><h2>${isNew ? 'Novo contato' : 'Editar contato'}</h2>${Z.closeBtn}</header>
      <form class="stack" id="f">
        <label class="field">Nome<input class="input" name="name" value="${esc(c?.name || '')}"></label>
        <label class="field">WhatsApp (com DDD)<input class="input" name="wa_id" value="${esc(c?.wa_id || '')}" ${isNew ? 'required' : 'disabled'} placeholder="(82) 99999-0000"></label>
        <div class="grid2"><label class="field">E-mail<input class="input" type="email" name="email" value="${esc(c?.email || '')}"></label>
          <label class="field">Empresa<input class="input" name="company" value="${esc(c?.company || '')}"></label></div>
        <label class="field">Observações<textarea class="input" name="notes">${esc(c?.notes || '')}</textarea></label>
        <div class="field">Etiquetas<div class="checks">${Z.lookups.tags.map(t => `<label><input type="checkbox" name="tag" value="${t.id}" ${ids.has(t.id) ? 'checked' : ''}> ${Z.chip(t)}</label>`).join('')}</div></div>
        ${isNew ? '' : `<label class="row"><input type="checkbox" name="blocked" ${c.blocked ? 'checked' : ''}> Bloquear (mensagens deste número serão ignoradas)</label>`}
        <div class="row"><span class="spacer"></span><button class="btn primary">${isNew ? 'Cadastrar contato' : 'Salvar alterações'}</button></div>
      </form>`, { center: true });
    m.el.querySelector('#f').onsubmit = Z.guard(async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = { name: f.name.value, email: f.email.value, company: f.company.value, notes: f.notes.value,
        tagIds: Z.$$('[name=tag]:checked', f).map(x => +x.value) };
      if (isNew) { body.wa_id = f.wa_id.value; await Z.api('/contacts', { body }); }
      else { body.blocked = f.blocked.checked; await Z.api('/contacts/' + c.id, { method: 'PUT', body }); }
      m.close(); Z.toast(isNew ? 'Contato cadastrado.' : 'Contato atualizado.'); done?.();
    });
  }

  function importDialog() {
    const m = Z.overlay(`<header><h2>Importar contatos</h2>${Z.closeBtn}</header>
      <p class="small" style="margin:0">Planilha CSV com cabeçalho. Colunas reconhecidas: <b>nome</b>, <b>telefone</b>, email, empresa, etiquetas (separe várias com |). Contatos já existentes são atualizados.</p>
      <input type="file" class="input" id="file" accept=".csv,text/csv">
      <label class="field">Aplicar também a etiqueta<select class="input" id="tag">${Z.options(Z.lookups.tags, '', 'name', 'Nenhuma')}</select></label>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Importar</button></div>`, { center: true });
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const file = m.el.querySelector('#file').files[0];
      if (!file) throw new Error('Escolha o arquivo CSV.');
      const fd = new FormData(); fd.append('file', file); fd.append('tagId', m.el.querySelector('#tag').value);
      const r = await Z.api('/contacts/import', { body: fd });
      m.close(); Z.toast(`${r.created} novo(s), ${r.updated} atualizado(s)${r.invalid ? `, ${r.invalid} telefone(s) inválido(s) ignorado(s)` : ''}.`);
      Z.lookups.tags = await Z.api('/tags'); load();
    });
  }

  return { mount, unmount() {}, editDialog };
})();
