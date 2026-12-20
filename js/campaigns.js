// Campanhas de disparo: público por etiquetas ou planilha, template aprovado,
// início imediato ou agendado, controle de velocidade e histórico.
Z.views.campaigns = (() => {
  const { esc } = Z;
  const ST = { draft: 'Rascunho', scheduled: 'Agendada', running: 'Enviando', paused: 'Pausada', done: 'Concluída', canceled: 'Cancelada' };
  const STC = { running: 'var(--tide)', scheduled: 'var(--blue)', paused: 'var(--amber)', canceled: 'var(--red)' };
  let root, off;

  function mount(r) {
    root = r;
    root.innerHTML = `<div class="page"><div class="pagehead"><h1>Campanhas</h1><button class="btn primary" id="new">Nova campanha</button></div><div id="list"></div></div>`;
    Z.$('#new', root).onclick = newDialog;
    off = Z.on('campaign:progress', () => load());
    load();
  }

  function bar(k) {
    const t = k.total || 1;
    return `<div class="progress" title="${k.read} lidas · ${k.delivered - k.read} entregues · ${k.sent - k.delivered} enviadas · ${k.failed} falhas · ${k.pending} na fila">
      <i style="width:${k.read / t * 100}%;background:var(--blue)"></i><i style="width:${(k.delivered - k.read) / t * 100}%;background:var(--tide)"></i>
      <i style="width:${(k.sent - k.delivered) / t * 100}%;background:color-mix(in srgb,var(--tide) 45%,transparent)"></i><i style="width:${k.failed / t * 100}%;background:var(--red)"></i></div>`;
  }

  async function load() {
    const rows = await Z.api('/campaigns').catch(e => (Z.toast(e.message, 'err'), []));
    Z.$('#list', root).innerHTML = rows.length ? `<div class="card" style="overflow-x:auto"><table class="t"><thead><tr><th>Campanha</th><th>Status</th><th style="min-width:160px">Progresso</th>
      <th>Público</th><th class="hide-m">Entregues</th><th class="hide-m">Lidas</th><th class="hide-m">Responderam</th><th class="hide-m">Criada</th></tr></thead><tbody>
      ${rows.map(k => `<tr class="click" data-id="${k.id}"><td><b>${esc(k.name)}</b><br><span class="small muted">${esc(k.template_name || '')} · ${esc(k.channel_name)}</span></td>
        <td><span class="chip" style="--c:${STC[k.status] || 'var(--ink-3)'}">${ST[k.status]}</span>${k.status === 'scheduled' ? `<br><span class="small muted">${Z.fmtDateTime(k.scheduled_at)}</span>` : ''}</td>
        <td>${bar(k)}<span class="small muted">${k.total - k.pending} de ${k.total}</span></td><td>${k.total}</td>
        <td class="hide-m">${k.delivered}</td><td class="hide-m">${k.read}</td><td class="hide-m">${k.replied}</td><td class="hide-m">${Z.fmtDate(k.created_at)} · ${esc(k.author_name || '')}</td></tr>`).join('')}
      </tbody></table></div>`
      : `<div class="empty card"><strong>Nenhuma campanha ainda</strong>Escolha um template aprovado e um público por etiqueta ou planilha para disparar.</div>`;
    Z.$$('tr[data-id]', root).forEach(tr => tr.onclick = () => detail(+tr.dataset.id));
  }

  function newDialog() {
    const tpls = Z.lookups.templates;
    if (!tpls.length) return Z.toast('Cadastre um template aprovado em Administração › Templates antes de criar campanhas.', 'warn');
    const now = new Date(Date.now() + 3600e3); now.setMinutes(0, 0, 0);
    const local = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const d = Z.overlay(`<header><h2>Nova campanha</h2>${Z.closeBtn}</header>
      <form class="stack" id="f">
        <label class="field">Nome interno<input class="input" name="name" required placeholder="Ex.: Lançamento coleção verão"></label>
        <label class="field">Enviar pelo número<select class="input" name="channelId">${Z.options(Z.lookups.channels.filter(c => c.active), '', c => `${c.name} (${c.display_phone})`)}</select></label>
        <label class="field">Template aprovado<select class="input" name="templateId" id="tpl">${Z.options(tpls, tpls[0].id)}</select></label>
        <p class="small" id="prev" style="margin:0;padding:10px;background:var(--bubble-out);border-radius:8px;white-space:pre-wrap"></p>
        <div class="stack" id="params"></div>
        <div class="field">Público por etiqueta<div class="checks">${Z.lookups.tags.map(t => `<label><input type="checkbox" name="tag" value="${t.id}"> ${Z.chip(t)}</label>`).join('')}</div>
          <span class="small muted" id="aud">Selecione etiquetas para ver o tamanho do público.</span></div>
        <label class="field">E/ou planilha CSV (colunas nome e telefone)<input class="input" type="file" name="file" accept=".csv,text/csv"></label>
        <div class="grid2">
          <label class="field">Quando<select class="input" name="when" id="when"><option value="now">Disparar agora</option><option value="later">Agendar</option><option value="draft">Salvar como rascunho</option></select></label>
          <label class="field">Velocidade (mensagens/min)<input class="input" type="number" name="rate" value="30" min="1" max="600"></label></div>
        <label class="field hidden" id="atwrap">Data e hora<input class="input" type="datetime-local" name="at" value="${local}"></label>
        <p class="small muted" style="margin:0">Use {nome} nas variáveis para personalizar com o primeiro nome de cada contato. Contatos bloqueados são ignorados. Velocidades menores reduzem o risco de bloqueio do número por denúncias.</p>
        <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Criar campanha</button></div>
      </form>`);
    const f = d.el.querySelector('#f');
    const sync = () => {
      const t = tpls.find(x => x.id === +f.templateId.value);
      d.el.querySelector('#prev').textContent = t.preview;
      d.el.querySelector('#params').innerHTML = Array.from({ length: t.params_count }, (_, i) =>
        `<label class="field">Variável {{${i + 1}}}<input class="input" data-p value="${i === 0 ? '{nome}' : ''}" required></label>`).join('');
    };
    f.templateId.onchange = sync; sync();
    f.when.onchange = () => { d.el.querySelector('#atwrap').classList.toggle('hidden', f.when.value !== 'later'); d.el.querySelector('#go').textContent = { now: 'Disparar campanha', later: 'Agendar campanha', draft: 'Salvar rascunho' }[f.when.value]; };
    f.when.onchange();
    Z.$$('[name=tag]', f).forEach(cb => cb.onchange = async () => {
      const ids = Z.$$('[name=tag]:checked', f).map(x => +x.value);
      const { count } = await Z.api('/campaigns/audience', { body: { tagIds: ids } });
      d.el.querySelector('#aud').textContent = ids.length ? `${count} contato(s) com essas etiquetas.` : 'Selecione etiquetas para ver o tamanho do público.';
    });
    f.onsubmit = Z.guard(async (e) => {
      e.preventDefault();
      const fd = new FormData();
      fd.append('name', f.name.value); fd.append('channelId', f.channelId.value); fd.append('templateId', f.templateId.value);
      fd.append('params', JSON.stringify(Z.$$('[data-p]', f).map(i => i.value)));
      fd.append('tagIds', Z.$$('[name=tag]:checked', f).map(x => x.value).join(','));
      fd.append('ratePerMin', f.rate.value);
      if (f.file.files[0]) fd.append('file', f.file.files[0]);
      if (f.when.value === 'now') fd.append('startNow', 'true');
      if (f.when.value === 'later') fd.append('scheduledAt', new Date(f.at.value).toISOString());
      if (f.when.value === 'now' && !(await Z.confirm('Disparar agora para todo o público selecionado?', 'Disparar'))) return;
      const r = await Z.api('/campaigns', { body: fd });
      d.close(); Z.toast(`Campanha criada para ${r.recipients} contato(s)${r.invalid ? ` · ${r.invalid} telefone(s) inválido(s) na planilha` : ''}.`);
      load();
    });
  }

  async function detail(id) {
    const k = await Z.api('/campaigns/' + id).catch(e => Z.toast(e.message, 'err'));
    if (!k) return;
    const RS = { pending: 'Na fila', sent: 'Enviada', delivered: 'Entregue', read: 'Lida', failed: 'Falhou', skipped: 'Ignorada' };
    const d = Z.overlay(`<header><h2>${esc(k.name)}</h2>${Z.closeBtn}</header>
      <div class="kv"><span>Status</span><span>${ST[k.status]}</span><span>Template</span><span>${esc(k.template_name)}</span><span>Número</span><span>${esc(k.channel_name)}</span>
        <span>Velocidade</span><span>${k.rate_per_min}/min</span><span>Início</span><span>${Z.fmtDateTime(k.started_at || k.scheduled_at) || '—'}</span><span>Fim</span><span>${Z.fmtDateTime(k.finished_at) || '—'}</span></div>
      <p class="small" style="margin:0;padding:10px;background:var(--bubble-out);border-radius:8px;white-space:pre-wrap">${esc(k.preview)}</p>
      ${bar(k)}
      <div class="kpis" style="margin:0"><div class="kpi"><div class="v">${k.total}</div><div class="l">Público</div></div><div class="kpi"><div class="v">${k.delivered}</div><div class="l">Entregues</div></div>
        <div class="kpi"><div class="v">${k.read}</div><div class="l">Lidas</div></div><div class="kpi"><div class="v">${k.replied}</div><div class="l">Responderam</div></div><div class="kpi"><div class="v">${k.failed}</div><div class="l">Falhas</div></div></div>
      <div class="row wrap">
        ${['draft', 'paused', 'scheduled'].includes(k.status) ? '<button class="btn primary" data-a="start">Disparar agora</button>' : ''}
        ${['running', 'scheduled'].includes(k.status) ? '<button class="btn" data-a="pause">Pausar</button>' : ''}
        ${!['done', 'canceled'].includes(k.status) ? '<button class="btn danger" data-a="cancel">Cancelar campanha</button>' : ''}</div>
      <h3>Destinatários</h3>
      <table class="t"><thead><tr><th>Contato</th><th>Status</th><th>Enviada</th></tr></thead><tbody>
      ${k.recipients.map(r => `<tr><td>${esc(r.name || Z.phone(r.wa_id))}<br><span class="small muted">${esc(Z.phone(r.wa_id))}</span></td>
        <td title="${esc(r.error || '')}" style="${r.status === 'failed' ? 'color:var(--red)' : ''}">${RS[r.status] || r.status}${r.error ? ` · ${esc(r.error)}` : ''}</td><td>${Z.fmtDateTime(r.sent_at)}</td></tr>`).join('')}</tbody></table>`);
    Z.$$('[data-a]', d.el).forEach(b => b.onclick = Z.guard(async () => {
      if (b.dataset.a === 'cancel' && !(await Z.confirm('Cancelar a campanha? Os envios pendentes não serão feitos.', 'Cancelar campanha'))) return;
      await Z.api(`/campaigns/${k.id}/${b.dataset.a}`, { method: 'POST' });
      d.close(); load(); detail(k.id);
    }));
  }

  return { mount, unmount() { off?.(); } };
})();
