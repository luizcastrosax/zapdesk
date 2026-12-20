// Dashboards e relatórios gerenciais: operação ao vivo, atendimento, vendas e campanhas.
Z.views.dashboard = (() => {
  const { esc } = Z;
  let root, timer;
  const iso = (d) => d.toISOString().slice(0, 10);
  const S = { from: iso(new Date(Date.now() - 29 * 864e5)), to: iso(new Date()) };
  const mins = (v) => (v == null ? '—' : v < 60 ? `${Math.round(v)} min` : `${Math.floor(v / 60)}h${String(Math.round(v % 60)).padStart(2, '0')}`);

  function mount(r) {
    root = r;
    root.innerHTML = `<div class="page"><div class="pagehead"><h1>Painel gerencial</h1>
      <select class="input" id="preset" style="max-width:160px" aria-label="Período"><option value="0">Hoje</option><option value="6">Últimos 7 dias</option><option value="29" selected>Últimos 30 dias</option><option value="89">Últimos 90 dias</option><option value="c">Personalizado</option></select>
      <input type="date" class="input hidden" id="from" style="max-width:150px" value="${S.from}" aria-label="De"><input type="date" class="input hidden" id="to" style="max-width:150px" value="${S.to}" aria-label="Até">
      <button class="btn" id="csv">Exportar atendimentos (CSV)</button></div><div id="body"></div></div>`;
    Z.$('#preset', root).onchange = (e) => {
      const c = e.target.value === 'c';
      Z.$('#from', root).classList.toggle('hidden', !c); Z.$('#to', root).classList.toggle('hidden', !c);
      if (!c) { S.to = iso(new Date()); S.from = iso(new Date(Date.now() - +e.target.value * 864e5)); load(); }
    };
    Z.$('#from', root).onchange = (e) => { S.from = e.target.value; load(); };
    Z.$('#to', root).onchange = (e) => { S.to = e.target.value; load(); };
    Z.$('#csv', root).onclick = () => Z.download(`/reports/export?from=${S.from}&to=${S.to}`, `atendimentos_${S.from}_${S.to}.csv`);
    timer = setInterval(load, 60000);
    load();
  }

  async function load() {
    let d;
    try { d = await Z.api(`/reports/dashboard?from=${S.from}&to=${S.to}`); } catch (e) { return Z.toast(e.message, 'err'); }
    const k = d.kpi, l = d.live, s = d.sales;
    const resolvedPct = k.total ? Math.round((k.resolved / k.total) * 100) : 0;
    // preenche dias sem movimento para o gráfico não "pular"
    const days = []; for (let t = new Date(d.period.from + 'T12:00'); t <= new Date(d.period.to + 'T12:00'); t = new Date(+t + 864e5)) days.push(iso(t));
    const dayMap = Object.fromEntries(d.byDay.map(x => [x.day, x.total]));
    const hourMap = Object.fromEntries(d.byHour.map(x => [x.hour, x.n]));

    Z.$('#body', root).innerHTML = `
      <h2 style="margin-bottom:10px">Agora</h2>
      <div class="kpis">
        <div class="kpi ${l.queued ? 'alert' : 'live'}"><div class="v">${l.queued}</div><div class="l">Na fila${l.queued ? ` · mais antigo há ${mins(l.oldest_queue_min)}` : ''}</div></div>
        <div class="kpi live"><div class="v">${l.open}</div><div class="l">Em atendimento</div></div>
        <div class="kpi live"><div class="v">${l.pending}</div><div class="l">Aguardando cliente</div></div>
        <div class="kpi live"><div class="v">${l.online}</div><div class="l">Atendentes online</div></div>
        <div class="kpi ${d.followups.overdue ? 'alert' : ''}"><div class="v">${d.followups.overdue || 0}</div><div class="l">Follow-ups atrasados</div></div>
      </div>
      <h2 style="margin-bottom:10px">No período</h2>
      <div class="kpis">
        <div class="kpi"><div class="v">${k.total}</div><div class="l">Atendimentos abertos</div></div>
        <div class="kpi"><div class="v">${resolvedPct}%</div><div class="l">Resolvidos (${k.resolved || 0})</div></div>
        <div class="kpi"><div class="v">${mins(k.avg_first_response_min)}</div><div class="l">Tempo médio da 1ª resposta</div></div>
        <div class="kpi"><div class="v">${mins(k.avg_resolution_min)}</div><div class="l">Tempo médio até encerrar</div></div>
        <div class="kpi"><div class="v">${k.inbound || 0} / ${k.outbound || 0}</div><div class="l">Mensagens recebidas / enviadas</div></div>
        <div class="kpi"><div class="v">${k.avg_rating ?? '—'}</div><div class="l">Avaliação média</div></div>
      </div>
      <div class="panels">
        <div class="panel"><h2>Atendimentos por dia</h2>${Z.columnChart(days.map(x => ({ l: x.slice(8, 10) + '/' + x.slice(5, 7), v: dayMap[x] || 0 })))}</div>
        <div class="panel"><h2>Mensagens recebidas por hora</h2>${Z.columnChart(Array.from({ length: 24 }, (_, h) => ({ l: h + 'h', v: hourMap[h] || 0 })))}</div>
        <div class="panel" style="grid-column:1/-1;overflow-x:auto"><h2>Desempenho por atendente</h2>
          <table class="t"><thead><tr><th>Atendente</th><th>Atendimentos</th><th>Resolvidos</th><th>Em aberto agora</th><th>1ª resposta</th><th>Tempo até encerrar</th><th>Mensagens</th><th>Avaliação</th></tr></thead><tbody>
          ${d.byAgent.map(a => `<tr><td><span class="dot ${a.status}"></span> ${esc(a.name)}</td><td>${a.handled}</td><td>${a.resolved || 0}</td><td>${a.open_now}</td>
            <td>${mins(a.avg_first_response_min)}</td><td>${mins(a.avg_resolution_min)}</td><td>${a.sent_messages}</td><td>${a.avg_rating ?? '—'}</td></tr>`).join('')}</tbody></table></div>
        <div class="panel"><h2>Por número</h2>${Z.barList(d.byChannel)}</div>
        <div class="panel"><h2>Por setor</h2>${Z.barList(d.byDepartment)}</div>
        <div class="panel"><h2>Etiquetas mais usadas</h2>${Z.barList(d.byTag)}</div>
      </div>
      <h2 style="margin:22px 0 10px">Vendas</h2>
      <div class="kpis">
        <div class="kpi"><div class="v">${Z.money(s.won_cents)}</div><div class="l">Ganho no período (${s.won || 0} negócios)</div></div>
        <div class="kpi"><div class="v">${s.win_rate == null ? '—' : s.win_rate + '%'}</div><div class="l">Taxa de conversão (ganhos ÷ fechados)</div></div>
        <div class="kpi"><div class="v">${Z.money(s.open_cents)}</div><div class="l">Em negociação</div></div>
        <div class="kpi"><div class="v">${Z.money(s.weighted_cents)}</div><div class="l">Previsão ponderada pela etapa</div></div>
      </div>
      <div class="panels">
        <div class="panel"><h2>Funil</h2>${Z.barList(d.funnel.map(f => ({ ...f, label: `${f.name} (${f.deals})`, color: f.kind === 'won' ? 'var(--tide)' : f.kind === 'lost' ? 'var(--red)' : 'var(--blue)' })), { label: 'label', value: 'value_cents', fmt: Z.money })}</div>
        <div class="panel"><h2>Ranking de vendedores</h2>${Z.barList(d.sellers, { value: 'won_cents', fmt: Z.money })}</div>
        <div class="panel"><h2>Motivos de perda</h2>${Z.barList(d.lostReasons, { label: 'reason', value: 'n', color: 'var(--red)' })}</div>
        <div class="panel"><h2>Campanhas no período</h2><div class="kv">
          <span>Campanhas</span><span>${d.campaigns.campaigns || 0}</span><span>Destinatários</span><span>${d.campaigns.recipients || 0}</span>
          <span>Enviadas</span><span>${d.campaigns.sent || 0}</span><span>Lidas</span><span>${d.campaigns.read || 0}${d.campaigns.sent ? ` (${Math.round(d.campaigns.read / d.campaigns.sent * 100)}%)` : ''}</span>
          <span>Falhas</span><span>${d.campaigns.failed || 0}</span></div></div>
      </div>`;
  }

  return { mount, unmount() { clearInterval(timer); } };
})();
