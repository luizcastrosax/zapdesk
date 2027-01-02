// Caixa de entrada unificada: fila, minhas conversas, chat e painel do contato.
Z.views.inbox = (() => {
  const S = { box: 'mine', filters: {}, list: [], counts: {}, cur: null, msgs: [], mode: 'reply', root: null, offs: [], timer: null, reloadT: null };
  const { esc } = Z;


  function igDesk(){
    const d=document.createElement('dialog');
    d.style.cssText='margin:auto;width:min(820px,96vw);max-height:94dvh;padding:18px;border:1px solid #aacbc4;border-radius:16px;background:#f2f8f7;color:#123735;overflow:auto';
    d.setAttribute('aria-label','iGreen Energy');
    d.innerHTML='<style>.igtools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0}.igtools button{background:#12675b;color:white;border:0;padding:10px;border-radius:8px;cursor:pointer}.igtools button:disabled{opacity:.5}.igfield{width:100%;padding:10px;background:white;color:#123735;border:1px solid #acc8c4;border-radius:8px;box-sizing:border-box}</style><div class="igtools"><b style="margin-right:auto">iGreen Energy · Luiz Castro</b><button id="reload">Atualizar</button><button id="exit">Fechar</button></div><small>WhatsApp · final 2238 · Atualização a cada 15 s · Revise antes de enviar</small><p role="status"></p><select class="igfield" aria-label="Conversa"></select><div id="thread" style="max-height:34vh;overflow:auto"></div><div class="igtools"><button id="suggest">Sugerir resposta</button><button id="older">Mais antigas</button></div><div id="refs"></div><textarea class="igfield" rows="4" aria-label="Resposta" placeholder="Revise ou escreva a resposta"></textarea><div class="igtools"><button id="copy">Copiar</button><button id="wa">Abrir no WhatsApp</button></div><small>Confira a conta de origem da iGreen e o destinatário antes de enviar.</small>';
    document.body.append(d);d.showModal();
    const $=s=>d.querySelector(s),list=$('select'),area=$('textarea'),status=$('[role=status]'),thread=$('#thread'),refs=$('#refs');
    const groups=new Map(),drafts=new Map();
    let rows=[],cur=[],prev='',seq=0,busy=false;
    async function call(op,data){
      const r=await fetch(Z.API.replace('/zapdesk-api/api','/zapdesk-coex/igreen/')+op,{method:'POST',headers:{Authorization:'Bearer '+Z.token,'Content-Type':'application/json'},body:JSON.stringify(data)});
      if(!r.ok)throw Error([401,403].includes(r.status)?'Entre como administrador autorizado da iGreen.':'Falha na consulta. Tente atualizar.');
      return r.json()
    }
    const inbound=()=>cur.find(r=>r.kind==='message.received'&&r.message?.content?.body);
    function draw(){
      seq++;if(prev)drafts.set(prev,area.value);prev=list.value;area.value=drafts.get(prev)||'';refs.replaceChildren();
      cur=groups.get(prev)||[];thread.replaceChildren();
      for(const r of [...cur].reverse()){
        const a=document.createElement('div'),b=document.createElement('small'),incoming=r.kind==='message.received';
        a.style.cssText='padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;border-radius:10px;background:'+(incoming?'white':'#d3f1e5');
        b.textContent=(incoming?'Cliente':r.kind==='message.echo'?'Celular':'Atendimento')+' · '+new Date(r.received_at).toLocaleString('pt-BR');
        a.append(b,document.createElement('br'),document.createTextNode(r.message?.content?.body||'['+(r.message?.type||'Anexo')+']'));thread.append(a);
      }
      thread.scrollTop=thread.scrollHeight;$('#suggest').disabled=!inbound()
    }
    async function refresh(older=false,poll=false){
      if(busy)return;busy=true;if(!poll)status.textContent='Consultando…';
      try{
        const page=await call('cosend-inbox',older?{before:rows.at(-1)?.received_at}:{});
        if(!d.open)return;
        const fresh=poll&&page.length&&page[0].event_id!==rows[0]?.event_id;
        if(poll&&!fresh&&page[0]?.state===rows[0]?.state)return;
        const last=cur[0]?.event_id,keepScroll=thread.scrollTop;
        const incoming=page[0]?.message?.conversation_id||page[0]?.message?.contact_id;
        rows=[...new Map((older?rows.concat(page):poll?page.concat(rows):page).map(r=>[r.event_id,r])).values()];
        groups.clear();list.replaceChildren();
        for(const r of rows){
          const m=r.message||{},key=m.conversation_id||m.contact_id||r.event_id;
          if(!groups.has(key)){groups.set(key,[]);list.add(new Option([m.contact?.name,m.contact?.phone].filter(Boolean).join(' · ')||key,key))}
          groups.get(key).push(r)
        }
        if(groups.has(prev))list.value=prev;
        if(!poll)$('#older').disabled=page.length<50;
        status.textContent=(fresh&&prev!==incoming?'Nova atividade · confira a primeira conversa. ':'')+(rows.length?groups.size+' conversa(s) · '+rows.length+' mensagem(ns)':'Nenhuma mensagem desde a conexão.');
        if(poll&&prev===list.value&&groups.get(prev)?.[0]?.event_id===last)return;
        draw();if(older)thread.scrollTop=keepScroll;
      }catch(e){status.textContent=e.message}finally{busy=false}
    }
    list.onchange=draw;$('#reload').onclick=()=>refresh();$('#older').onclick=()=>refresh(true);
    $('#suggest').onclick=async()=>{
      const r=inbound();if(!r)return;
      const turn=++seq,old=area.value;refs.textContent='Consultando a base da iGreen…';
      try{
        const res=await call('cosend-draft',{event:r.event_id});if(turn!==seq||!d.open)return;
        refs.textContent=res.mode;
        for(const s of res.sources||[]){const el=document.createElement('details'),head=document.createElement('summary');head.textContent='Base iGreen · linha '+s.line;el.append(head,document.createTextNode(s.text));refs.append(el)}
        if(res.draft&&area.value===old&&(!old||confirm('Substituir seu rascunho?')))area.value=res.draft
      }catch(e){refs.textContent=e.message}
    };
    $('#copy').onclick=async()=>{if(!area.value.trim())return;try{await navigator.clipboard.writeText(area.value);status.textContent='Resposta copiada.'}catch{area.select();status.textContent='Copie o texto selecionado.'}};
    $('#wa').onclick=()=>{
      const phone=String(cur.find(r=>r.message?.contact?.phone)?.message.contact.phone||'').replace(/\D/g,'');
      if(!/^[1-9]\d{9,14}$/.test(phone)||!area.value.trim()){status.textContent='Confira o número e preencha a resposta.';return}
      if(confirm('Abrir conversa com +'+phone+'? Use o WhatsApp da iGreen.'))window.open('https://wa.me/'+phone+'?text='+encodeURIComponent(area.value.trim()),'_blank','noopener,noreferrer')
    };
    $('#exit').onclick=()=>d.close();d.onclose=()=>{clearInterval(timer);clearInterval(watcher);d.remove()};
    const watcher=setInterval(()=>{if(d.open&&!document.hidden)refresh(false,true)},15000);
    const timer=setInterval(()=>{if(!Z.token||!S.root?.isConnected||!S.root.querySelector('#greenDesk'))d.close()},1500);
    refresh()
  }

  function mount(root, params) {
    S.root = root;
    if (params.id) S.pendingOpen = +params.id;
    root.innerHTML = `<div class="inbox" id="ibx">
      <div class="list">
        <div class="top">
          ${Z.me?.role==='admin'?'<button class="btn primary" id="greenDesk" style="width:100%;margin-bottom:8px">iGreen · WhatsApp · Luiz Castro</button>':''}
          <div class="tabs" role="tablist">
            <button data-box="mine">Minhas <span class="badge hidden" id="c-mine"></span></button>
            <button data-box="queue">Fila <span class="badge amber hidden" id="c-queue"></span></button>
            <button data-box="all">Todas</button>
          </div>
          <div class="row"><input class="input" id="q" placeholder="Buscar nome, telefone, nº do ticket ou texto" aria-label="Buscar">
            <button class="btn sm" id="ftoggle" aria-expanded="false" title="Filtros">Filtros</button>${Z.me?.role === 'admin' ? '<button class="btn sm" id="selec" aria-pressed="false" title="Selecionar conversas para apagar">Selecionar</button>' : ''}</div>
          <div class="ap-barra hidden" id="apbarra"><button class="btn sm" id="ap-todas">Marcar todas</button><button class="btn sm" id="ap-testes">Só os testes</button><span class="spacer"></span><button class="btn sm danger" id="ap-vai" disabled>Apagar</button></div>
          <div class="filters hidden" id="filters">
            <select class="input" data-f="channel" aria-label="Canal">${Z.options(Z.lookups.channels, '', 'name', 'Todos os números')}</select>
            <select class="input" data-f="department" aria-label="Setor">${Z.options(Z.lookups.departments, '', 'name', 'Todos os setores')}</select>
            <select class="input" data-f="assignee" aria-label="Atendente">${Z.options(Z.lookups.users, '', 'name', 'Qualquer atendente')}</select>
            <select class="input" data-f="tag" aria-label="Etiqueta">${Z.options(Z.lookups.tags, '', 'name', 'Qualquer etiqueta')}</select>
            <select class="input" data-f="status" aria-label="Status"><option value="">Ativos</option>${Object.entries(Z.STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
            <select class="input" data-f="priority" aria-label="Prioridade"><option value="">Qualquer prioridade</option>${Object.entries(Z.PRIO).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
            <input class="input" type="date" data-f="from" aria-label="De"><input class="input" type="date" data-f="to" aria-label="Até">
            <label class="row small"><input type="checkbox" data-f="unread" value="1"> Só não lidas</label>
            <button class="btn sm ghost" id="fclear">Limpar filtros</button>
          </div>
        </div>
        <div class="convs" id="convs"></div>
      </div>
      <section class="chat" id="chat"><div class="empty" style="margin:auto"><strong>Selecione uma conversa</strong>As mensagens dos seus números aparecem aqui em tempo real.</div></section>
      <aside class="side" id="side"></aside>
    </div>`;

    Z.$$('[data-box]', root).forEach(b => b.onclick = () => { S.box = b.dataset.box; load(); });
    let qT; Z.$('#q', root).oninput = (e) => { clearTimeout(qT); qT = setTimeout(() => { S.filters.q = e.target.value.trim(); load(); }, 250); };
    const greenDesk=root.querySelector('#greenDesk');if(greenDesk)greenDesk.onclick=igDesk;
    Z.$('#ftoggle', root).onclick = (e) => { const f = Z.$('#filters', root); f.classList.toggle('hidden'); e.target.setAttribute('aria-expanded', !f.classList.contains('hidden')); };
    Z.$$('[data-f]', root).forEach(el => el.onchange = () => { S.filters[el.dataset.f] = el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value; load(); });
    Z.$('#fclear', root).onclick = () => { S.filters = { q: S.filters.q }; Z.$$('[data-f]', root).forEach(el => el.type === 'checkbox' ? el.checked = false : el.value = ''); load(); };

    S.sel = null;   // Set com as conversas marcadas; null = fora do modo de seleção
    const bsel = Z.$('#selec', root);
    if (bsel) {
      bsel.onclick = () => { S.sel = S.sel ? null : new Set(); renderList(); };
      Z.$('#ap-todas', root).onclick = () => { const todas = S.list.every(c => S.sel.has(c.id)); S.list.forEach(c => todas ? S.sel.delete(c.id) : S.sel.add(c.id)); renderList(); };
      Z.$('#ap-testes', root).onclick = Z.guard(async () => { const t = await Z.apagar.testes(); if (!S.sel) return; S.sel = new Set(t); renderList(); if (!t.length) Z.toast('Não há conversas de teste.'); });
      Z.$('#ap-vai', root).onclick = () => apagar([...S.sel]);
    }
    S.offs = [
      Z.on('message:new', onMessage),
      Z.on('message:status', ({ messageId, status }) => { const m = S.msgs.find(x => x.id === messageId); if (m) { m.status = status; renderMsgs(true); } }),
      ...['conversation:new', 'conversation:update', 'conversation:assigned'].map(ev => Z.on(ev, onConvEvent)),
    ];
    S.timer = setInterval(renderList, 30000); // régua de espera avança sozinha
    if (!Z.isManager() || S.pendingOpen) S.box = S.pendingOpen ? 'all' : 'mine';
    load();
  }

  function unmount() { S.offs.forEach(f => f()); clearInterval(S.timer); S.cur = null; }

  async function load() {
    Z.$$('[data-box]', S.root).forEach(b => b.classList.toggle('on', b.dataset.box === S.box));
    const qs = new URLSearchParams({ box: S.box, ...Object.fromEntries(Object.entries(S.filters).filter(([, v]) => v)) });
    try {
      [S.list, S.counts] = await Promise.all([Z.api('/conversations?' + qs), Z.api('/conversations/counts')]);
    } catch (e) { return Z.toast(e.message, 'err'); }
    renderList();
    if (S.pendingOpen) { open(S.pendingOpen); S.pendingOpen = null; }
  }

  // Apaga (com lista e confirmação) e volta para a caixa de entrada sem a conversa aberta.
  const apagar = Z.guard(async (ids) => {
    if (!ids.length || !await Z.apagar.confirmar(ids)) return;
    if (S.cur && ids.includes(S.cur.id)) {
      S.cur = null; S.msgs = []; history.replaceState(null, '', '#/inbox');
      Z.$('#ibx', S.root).classList.remove('chatopen', 'showside');
      Z.$('#chat', S.root).innerHTML = '<div class="empty" style="margin:auto"><strong>Conversa apagada</strong>Selecione outra conversa.</div>'; Z.$('#side', S.root).innerHTML = '';
    }
    S.sel = null; await load();
  });
  function pintarSelecao() {
    const b = Z.$('#selec', S.root); if (!b) return;
    b.textContent = S.sel ? 'Cancelar' : 'Selecionar'; b.setAttribute('aria-pressed', !!S.sel);
    Z.$('#apbarra', S.root).classList.toggle('hidden', !S.sel);
    const v = Z.$('#ap-vai', S.root); v.disabled = !S.sel?.size; v.textContent = S.sel?.size ? `Apagar (${S.sel.size})` : 'Apagar';
  }

  // Cor da marca pelo número que recebeu a conversa: Horizontal azul, iGreen verde.
  const marca = (c) => /horizontal|mayara/i.test(c.channel_name || '') ? 'mc mc-hz' : /igreen|luiz castro/i.test(c.channel_name || '') ? 'mc mc-ig' : '';

  function renderList() {
    const el = Z.$('#convs', S.root); if (!el) return;
    pintarSelecao();
    for (const k of ['mine', 'queue']) { const b = Z.$('#c-' + k, S.root); const n = S.counts[k] || 0; b.textContent = n; b.classList.toggle('hidden', !n); }
    Z.app?.setBadge('inbox', S.counts.queue || 0);
    if (!S.list.length) {
      const msg = { mine: ['Nenhuma conversa com você', 'Pegue um cliente na aba Fila ou aguarde a distribuição automática.'],
        queue: ['Fila vazia', 'Todos os clientes já estão sendo atendidos.'], all: ['Nenhuma conversa encontrada', 'Ajuste a busca ou os filtros.'] }[S.box];
      el.innerHTML = `<div class="empty"><strong>${msg[0]}</strong>${msg[1]}</div>`;
      return;
    }
    el.innerHTML = S.list.map(c => {
      const w = Z.waitState(c);
      return `<div class="conv ${marca(c)} ${S.cur?.id === c.id ? 'on' : ''}" data-id="${c.id}" tabindex="0" role="${S.sel ? 'checkbox' : 'button'}" ${S.sel ? `aria-checked="${S.sel.has(c.id)}"` : ''}>
        ${S.sel ? `<span class="ap-marca ${S.sel.has(c.id) ? 'on' : ''}" aria-hidden="true">${S.sel.has(c.id) ? '✓' : ''}</span>` : Z.avatar(c.contact_name || c.wa_id, c.wa_id)}
        <div style="min-width:0">
          <div class="name">${esc(c.contact_name || Z.phone(c.wa_id))}</div>
          <div class="prev">${esc(c.last_message_preview || '')}</div>
          <div class="meta">
            ${c.priority === 'urgent' || c.priority === 'high' ? `<span class="chip prio-${c.priority}">${Z.PRIO[c.priority]}</span>` : ''}
            ${c.status === 'pending' ? '<span class="chip">Aguardando cliente</span>' : ''}
            ${S.box !== 'mine' && c.assignee_name ? `<span class="chip" style="--c:var(--blue)">${esc(c.assignee_name.split(' ')[0])}</span>` : ''}
            ${Z.lookups.channels.length > 1 ? `<span class="chip chip-mc">${esc(c.channel_name)}</span>` : ''}
            ${c.tags.map(t => Z.chip(t)).join('')}
          </div>
        </div>
        <div class="right">
          <span>${Z.relTime(c.last_message_at)}</span>
          ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}
          ${w ? `<span class="waitlabel ${w.cls}" title="Esperando primeira resposta">${Z.waitText(w.min)}</span>` : ''}
        </div>
        ${w ? `<span class="wait ${w.cls}" style="width:${w.pct}%"></span>` : ''}
      </div>`;
    }).join('');
    Z.$$('.conv', el).forEach(n => { const ir = () => { const id = +n.dataset.id; if (!S.sel) return open(id); S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); renderList(); }; n.onclick = ir; n.onkeydown = (e) => e.key === 'Enter' && ir(); });
  }

  async function open(id) {
    try {
      const [conv, msgs] = await Promise.all([Z.api('/conversations/' + id), Z.api(`/conversations/${id}/messages`)]);
      if (S.cur?.id !== conv.id) Z.$('#ibx', S.root).classList.remove('showside');
      S.cur = conv; S.msgs = msgs;
      history.replaceState(null, '', '#/inbox/' + id);
      Z.$('#ibx', S.root).classList.add('chatopen');
      renderChat(); renderSide(); renderList();
      carregarAnteriores(id);
      carregarIA(id);
      if (conv.unread) { await Z.api(`/conversations/${id}/read`, { method: 'POST' }); const i = S.list.find(x => x.id === id); if (i) i.unread = 0; renderList(); }
    } catch (e) { Z.toast(e.message, 'err'); }
  }

  // Atendente de IA da conversa: mostra quem está atendendo e permite devolver para a IA depois que um humano assumiu.
  function carregarIA(id) {
    S.ia = null; pintarIA();
    Z.conta('/ia-estado', { conversationId: id }).then(r => { if (S.cur?.id === id) { S.ia = { ...r, conv: id }; pintarIA(); } }).catch(() => {});
  }
  function pintarIA() {
    const el = S.root && Z.$('#iaslot', S.root);
    if (!el) return;
    if (!S.ia || S.ia.conv !== S.cur?.id || !S.ia.agente) { el.innerHTML = ''; return; }
    if (S.ia.estado === 'ia') { el.innerHTML = `<span class="small muted" title="A IA responde este cliente. Se você responder, ela para.">🤖 ${esc(S.ia.agente)} atendendo</span>`; return; }
    el.innerHTML = `<button class="btn sm" id="iadev" title="A IA volta a responder este cliente">🤖 Devolver para ${esc(S.ia.agente)}</button>`;
    el.querySelector('#iadev').onclick = Z.guard(async () => {
      if (!await Z.confirm(`Devolver esta conversa para ${S.ia.agente} (IA)? Ela volta a responder o cliente sozinha.`, 'Devolver')) return;
      const conv = S.cur.id;
      await Z.conta('/ia-devolver', { conversationId: conv });
      if (S.ia?.conv === conv) { S.ia.estado = 'ia'; pintarIA(); }
      Z.toast('Conversa devolvida para a IA.');
    });
  }

  function bodyHtml(m) {
    const url = m.media_url ? Z.midia(m.media_url) : null;
    let media = '';
    if (url) {
      if (m.type === 'image' || m.type === 'sticker') media = `<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="Imagem enviada" loading="lazy"></a>`;
      else if (m.type === 'video') media = `<video src="${esc(url)}" controls preload="metadata"></video>`;
      else if (m.type === 'audio') media = `<audio src="${esc(url)}" controls preload="none"></audio>`;
      else media = `<a href="${esc(url)}" target="_blank" rel="noopener">📄 Abrir documento</a><br>`;
    }
    const text = esc(m.body || '').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
    return media + (text ? `<span class="txt">${m.type === 'audio' ? '<small class="muted">Transcrição: </small>' : ''}${text}</span>` : '');
  }

  const TICKS = { pending: '🕓', sent: '✓', delivered: '✓✓', read: '✓✓', failed: '⚠ falhou', received: '' };
  // Conversas anteriores do mesmo cliente (encerradas): quem recebe a transferência entende o que já foi combinado.
  async function carregarAnteriores(id) {
    S.ant = null; S.antFor = id; S.verAnt = false;
    try {
      const res = await fetch(Z.API.replace('/zapdesk-api/api', '/zapdesk-fabrica') + '/historico/' + id, { headers: { Authorization: 'Bearer ' + Z.token } });
      const l = res.ok ? await res.json() : [];
      if (S.antFor === id) { S.ant = Array.isArray(l) ? l : []; if (S.ant.length) renderMsgs(true); }
    } catch { /* sem histórico, segue normal */ }
  }
  function anterioresHtml() {
    if (!S.cur || S.antFor !== S.cur.id || !S.ant?.length) return '';
    if (!S.verAnt) return `<div class="msg system"><button class="btn sm" id="verAnt">📜 Ver ${S.ant.length} mensagens de atendimentos anteriores deste cliente</button></div>`;
    let conv = null;
    return S.ant.map(m => {
      const cab = m.conv !== conv ? `<div class="daysep">Atendimento anterior #${m.conv} · ${Z.fmtDate(m.created_at)}</div>` : ''; conv = m.conv;
      if (m.direction === 'system') return cab + `<div class="msg system" style="opacity:.75">${esc(m.body)} · ${Z.fmtTime(m.created_at)}</div>`;
      const author = m.direction === 'note' ? `Nota interna · ${esc(m.author_name || '')}` : m.direction === 'out' ? esc(m.author_name || (m.ia ? m.ia : 'Automático')) : '';
      return cab + `<div class="msg ${m.direction}" style="opacity:.75">${author ? `<div class="author">${author}</div>` : ''}${bodyHtml(m)}<div class="foot"><span>${Z.fmtDateTime(m.created_at)}</span></div></div>`;
    }).join('') + `<div class="daysep">— Atendimento atual —</div>`;
  }

  function renderMsgs(keepScroll) {
    const box = Z.$('#msgs', S.root); if (!box) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    let lastDay = '';
    box.innerHTML = anterioresHtml() + S.msgs.map(m => {
      const day = Z.fmtDate(m.created_at);
      const sep = day !== lastDay ? `<div class="daysep">${day === new Date().toLocaleDateString('pt-BR') ? 'Hoje' : day}</div>` : '';
      lastDay = day;
      if (m.direction === 'system') return sep + `<div class="msg system">${esc(m.body)} · ${Z.fmtTime(m.created_at)}</div>`;
      const author = m.direction === 'note' ? `Nota interna · ${esc(m.author_name || '')}` : m.direction === 'out' ? esc(m.author_name || (String(m.wa_message_id || '').startsWith('ia.') ? m.wa_message_id.split('.')[1] : 'Automático')) : '';
      return sep + `<div class="msg ${m.direction}">
        ${author ? `<div class="author">${author}</div>` : ''}${bodyHtml(m)}
        <div class="foot">${m.type === 'template' ? '<span>template</span>' : ''}<span>${Z.fmtTime(m.created_at)}</span>
        ${m.direction === 'out' ? `<span class="tick ${m.status}" title="${esc(m.error || m.status)}">${TICKS[m.status] || ''}</span>` : ''}</div>
      </div>`;
    }).join('');
    const va = Z.$('#verAnt', box); if (va) va.onclick = () => { S.verAnt = true; renderMsgs(true); box.scrollTop = 0; };
    if (!keepScroll || atBottom) box.scrollTop = box.scrollHeight;
  }

  function renderChat() {
    const c = S.cur;
    const chat = Z.$('#chat', S.root);
    const mine = c.assignee_id === Z.me.id;
    chat.innerHTML = `
      <div class="chathead ${marca(c)}">
        <button class="btn sm back" id="back" aria-label="Voltar para a lista">‹</button>
        ${Z.avatar(c.contact_name || c.wa_id, c.wa_id)}
        <div class="who"><b>${esc(c.contact_name || Z.phone(c.wa_id))}</b>
          <span class="muted small">#${c.id} · ${esc(Z.phone(c.wa_id))} · via ${esc(c.channel_name)}${c.department_name ? ' · ' + esc(c.department_name) : ''}</span></div>
        ${c.status === 'queued' || (!mine && !c.assignee_id) ? '<button class="btn primary sm" data-act="assign">Atender</button>' : ''}
        ${c.status !== 'resolved' ? '<button class="btn sm" data-act="transfer">Transferir</button>' : ''}
        ${c.status === 'open' ? '<button class="btn sm" data-act="pending" title="Aguardando retorno do cliente">Pendente</button>' : ''}
        ${c.status !== 'resolved' ? '<button class="btn sm" data-act="resolved">Encerrar</button>' : '<button class="btn sm" data-act="open">Reabrir</button>'}
        <button class="btn sm" data-act="fabrica" title="Mandar pedido para a Fábrica Horizontal">🏭 Fábrica</button>
        <span id="iaslot"></span>
        ${Z.me?.role === 'admin' ? '<button class="btn sm danger" id="apconv" title="Apagar esta conversa">Apagar</button>' : ''}
        <button class="btn sm ghost" id="showside" aria-label="Detalhes do contato">Detalhes</button>
      </div>
      <div class="msgs" id="msgs"></div>
      <div class="composer ${S.mode === 'note' ? 'note' : ''}" id="composer">
        ${!c.window_open ? `<div class="windowwarn">O cliente não escreve há mais de 24h. O WhatsApp só permite iniciar contato com um template aprovado.
          <button class="btn sm" data-act="template">Enviar template</button></div>` : ''}
        <div class="modes"><button data-mode="reply" class="${S.mode === 'reply' ? 'on' : ''}">Responder</button>
          <button data-mode="note" class="note ${S.mode === 'note' ? 'on' : ''}">Nota interna</button><span class="spacer"></span>
          <button data-act="schedule" title="Agendar envio">Agendar</button><button data-act="template" title="Enviar template aprovado">Template</button></div>
        <div class="row" style="align-items:flex-end">
          <label class="btn ghost" title="Anexar arquivo" aria-label="Anexar arquivo">📎<input type="file" id="file" hidden accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.xls,.xlsx"></label>
          <textarea id="txt" rows="1" placeholder="${S.mode === 'note' ? 'Nota visível só para a equipe' : 'Digite a mensagem. Use / para respostas rápidas'}" aria-label="Mensagem"></textarea>
          <button class="btn primary" id="send">${S.mode === 'note' ? 'Salvar nota' : 'Enviar'}</button>
        </div>
      </div>`;
    renderMsgs();
    pintarIA();

    Z.$('#back', chat).onclick = () => { Z.$('#ibx', S.root).classList.remove('chatopen', 'showside'); S.cur = null; history.replaceState(null, '', '#/inbox'); renderList(); };
    const bap = Z.$('#apconv', chat); if (bap) bap.onclick = () => apagar([c.id]);
    Z.$('#showside', chat).onclick = () => Z.$('#ibx', S.root).classList.toggle('showside');
    Z.$$('[data-mode]', chat).forEach(b => b.onclick = () => { S.mode = b.dataset.mode; renderChat(); Z.$('#txt', S.root).focus(); });
    Z.$$('[data-act]', chat).forEach(b => b.onclick = () => action(b.dataset.act));
    const txt = Z.$('#txt', chat);
    txt.oninput = () => { txt.style.height = 'auto'; txt.style.height = Math.min(160, txt.scrollHeight) + 'px'; quickReplies(txt); };
    txt.onkeydown = (e) => {
      const pop = Z.$('.qr-pop', chat);
      if (pop && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) return navPop(e, pop, txt);
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    };
    Z.$('#send', chat).onclick = send;
    Z.$('#file', chat).onchange = (e) => uploadFile(e.target.files[0]);
    // Arrastar e soltar arquivo no chat
    chat.ondragover = (e) => e.preventDefault();
    chat.ondrop = (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) uploadFile(e.dataTransfer.files[0]); };
  }

  function quickReplies(txt) {
    const comp = Z.$('#composer', S.root);
    Z.$('.qr-pop', comp)?.remove();
    const v = txt.value;
    if (!v.startsWith('/') || v.includes(' ') || S.mode === 'note') return;
    const list = Z.lookups.quickReplies.filter(q => q.shortcut.startsWith(v)).slice(0, 8);
    if (!list.length) return;
    const pop = document.createElement('div');
    pop.className = 'qr-pop';
    pop.innerHTML = list.map((q, i) => `<div data-i="${i}" class="${i === 0 ? 'on' : ''}"><b>${esc(q.shortcut)}</b><span class="muted">${esc(q.body.slice(0, 80))}</span></div>`).join('');
    pop.onclick = (e) => { const d = e.target.closest('[data-i]'); if (d) pick(list[+d.dataset.i], txt); };
    pop._list = list;
    comp.append(pop);
  }
  function navPop(e, pop, txt) {
    const items = Z.$$('[data-i]', pop); let i = items.findIndex(x => x.classList.contains('on'));
    e.preventDefault();
    if (e.key === 'Escape') return pop.remove();
    if (e.key === 'ArrowDown') i = (i + 1) % items.length;
    else if (e.key === 'ArrowUp') i = (i - 1 + items.length) % items.length;
    else return pick(pop._list[i], txt);
    items.forEach((x, j) => x.classList.toggle('on', j === i));
  }
  function pick(q, txt) {
    txt.value = q.body.replaceAll('{atendente}', Z.me.name.split(' ')[0]).replaceAll('{nome}', (S.cur.contact_name || '').split(' ')[0]);
    Z.$('.qr-pop', S.root)?.remove();
    txt.focus(); txt.dispatchEvent(new Event('input'));
  }

  const send = Z.guard(async () => {
    const txt = Z.$('#txt', S.root);
    const body = txt.value.trim();
    if (!body) return;
    const btn = Z.$('#send', S.root); btn.disabled = true;
    try {
      const path = `/conversations/${S.cur.id}/${S.mode === 'note' ? 'notes' : 'messages'}`;
      const m = await Z.api(path, { body: { body } });
      txt.value = ''; txt.style.height = '';
      if (!S.msgs.some(x => x.id === m.id)) { S.msgs.push(m); renderMsgs(); }
      if (m.status === 'failed') Z.toast('Mensagem não entregue: ' + (m.error || 'erro no WhatsApp'), 'err');
    } finally { btn.disabled = false; txt.focus(); }
  });

  const uploadFile = Z.guard(async (file) => {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) throw new Error('Arquivo acima de 16 MB.');
    const fd = new FormData(); fd.append('file', file); fd.append('caption', Z.$('#txt', S.root)?.value || '');
    Z.toast('Enviando ' + file.name + '…');
    const m = await Z.api(`/conversations/${S.cur.id}/media`, { body: fd });
    if (!S.msgs.some(x => x.id === m.id)) { S.msgs.push(m); renderMsgs(); }
    Z.$('#txt', S.root).value = '';
  });

  async function action(act) {
    const c = S.cur;
    try {
      if (act === 'assign') { S.cur = await Z.api(`/conversations/${c.id}/assign-me`, { method: 'POST' }); }
      else if (['pending', 'resolved', 'open'].includes(act)) {
        if (act === 'resolved' && !(await Z.confirm('Encerrar este atendimento?', 'Encerrar'))) return;
        S.cur = await Z.api(`/conversations/${c.id}/status`, { body: { status: act } });
      }
      else if (act === 'transfer') return transferDialog();
      else if (act === 'template') return templateDialog();
      else if (act === 'schedule') return scheduleDialog();
      else if (act === 'fabrica') return fabricaDialog();
      S.msgs = await Z.api(`/conversations/${c.id}/messages`);
      renderChat(); renderSide(); load();
    } catch (e) { Z.toast(e.message, 'err'); }
  }

  function transferDialog() {
    const m = Z.overlay(`<header><h2>Transferir atendimento</h2>${Z.closeBtn}</header>
      <label class="field">Setor<select class="input" id="tdep">${Z.options(Z.lookups.departments, S.cur.department_id, 'name', 'Manter setor atual')}</select></label>
      <label class="field">Atendente<select class="input" id="tusr">${Z.options(Z.lookups.users.filter(u => u.active), '', u => `${u.name} ${u.status === 'online' ? '● online' : ''}`, 'Deixar na fila do setor')}</select></label>
      <label class="field">Recado para quem recebe (opcional)<input class="input" id="tnote" placeholder="Ex.: cliente quer segunda via do boleto"></label>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Transferir</button></div>`, { center: true });
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const toDepartmentId = +m.el.querySelector('#tdep').value || null;
      const toUserId = +m.el.querySelector('#tusr').value || null;
      if (!toDepartmentId && !toUserId) throw new Error('Escolha um setor ou um atendente.');
      await Z.api(`/conversations/${S.cur.id}/transfer`, { body: { toDepartmentId: toDepartmentId !== S.cur.department_id ? toDepartmentId : null, toUserId, note: m.el.querySelector('#tnote').value } });
      m.close(); Z.toast('Atendimento transferido.');
      open(S.cur.id); load();
    });
  }

  // ----- Fábrica Horizontal: pedido de mockup, ajuste de arte ou recado para a produção -----
  const FAB = Z.API.replace('/zapdesk-api/api', '/zapdesk-fabrica');
  const fab = async (path, body) => {
    const res = await fetch(FAB + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + Z.token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Falha ao falar com a fábrica');
    return data;
  };
  const FAB_TIPO = { mockup: '🎨 Mockup / arte', ajuste_arte: '✏️ Ajuste na arte', producao: '🧵 Recado para a produção' };
  const FAB_ST = { aberta: 'Novo, aguardando a fábrica', andamento: 'Em andamento na fábrica', concluida: 'Concluído' };
  async function fabricaDialog() {
    const conv = S.cur;
    const m = Z.overlay(`<header><h2>🏭 Mandar para a fábrica</h2>${Z.closeBtn}</header>
      <p class="small muted">O pedido cai no painel da Fábrica Horizontal. Se o cliente ainda não estiver no CRM do Radar, ele é cadastrado pelo telefone.</p>
      <label class="field">O que a fábrica precisa fazer<select class="input" id="ftipo">${Object.entries(FAB_TIPO).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label class="field">Detalhes<textarea class="input" id="ftxt" rows="4" placeholder="Ex.: 50 camisas dry fit azul-marinho, logo no peito, nomes nas costas. Arte enviada pelo cliente na conversa."></textarea></label>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Mandar para a fábrica</button></div>
      <div id="fhist" class="stack small muted">Carregando pedidos anteriores…</div>`, { center: true });
    fab('/conversa/' + conv.id).then(l => {
      m.el.querySelector('#fhist').innerHTML = l.length ? '<b>Pedidos já feitos para este cliente</b>' + l.map(x => `<div class="card" style="padding:8px">${FAB_TIPO[x.tipo] || esc(x.tipo)} · <b>${FAB_ST[x.status] || esc(x.status)}</b> · ${new Date(x.criado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}<br>${esc(x.texto)}${x.resposta ? `<br>↳ Fábrica: ${esc(x.resposta)}` : ''}</div>`).join('') : '';
    }).catch(() => { m.el.querySelector('#fhist').textContent = ''; });
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const texto = m.el.querySelector('#ftxt').value.trim();
      if (texto.length < 3) throw new Error('Escreva o que a fábrica precisa fazer.');
      const r = await fab('/enviar', { conversationId: conv.id, tipo: m.el.querySelector('#ftipo').value, texto });
      m.close();
      Z.toast(r.lead_novo ? 'Enviado à fábrica. Cliente cadastrado no CRM do Radar.' : 'Enviado à fábrica.');
    });
  }

  function templateFields(tpl, prefix = 'p') {
    return Array.from({ length: tpl?.params_count || 0 }, (_, i) =>
      `<label class="field">Variável {{${i + 1}}}<input class="input" data-${prefix}="${i}" value="${i === 0 ? esc((S.cur?.contact_name || '').split(' ')[0]) : ''}"></label>`).join('');
  }

  function templateDialog() {
    const tpls = Z.lookups.templates.filter(t => !t.channel_id || t.channel_id === S.cur.channel_id);
    if (!tpls.length) return Z.toast('Nenhum template cadastrado para este número. Cadastre em Administração › Templates.', 'warn');
    const m = Z.overlay(`<header><h2>Enviar template</h2>${Z.closeBtn}</header>
      <label class="field">Template aprovado<select class="input" id="tpl">${Z.options(tpls, tpls[0].id)}</select></label>
      <p class="small muted" id="tprev"></p><div class="stack" id="tparams"></div>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Enviar template</button></div>`, { center: true });
    const sync = () => { const t = tpls.find(x => x.id === +m.el.querySelector('#tpl').value); m.el.querySelector('#tprev').textContent = t.preview; m.el.querySelector('#tparams').innerHTML = templateFields(t); };
    m.el.querySelector('#tpl').onchange = sync; sync();
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const params = Z.$$('[data-p]', m.el).map(i => i.value);
      const msg = await Z.api(`/conversations/${S.cur.id}/messages`, { body: { templateId: +m.el.querySelector('#tpl').value, params } });
      m.close(); if (!S.msgs.some(x => x.id === msg.id)) { S.msgs.push(msg); renderMsgs(); }
    });
  }

  function scheduleDialog() {
    const def = new Date(Date.now() + 3600e3); def.setMinutes(0, 0, 0);
    const local = new Date(def - def.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const tpls = Z.lookups.templates.filter(t => !t.channel_id || t.channel_id === S.cur.channel_id);
    const m = Z.overlay(`<header><h2>Agendar mensagem</h2>${Z.closeBtn}</header>
      <label class="field">Enviar em<input class="input" type="datetime-local" id="when" value="${local}"></label>
      <label class="field">Tipo<select class="input" id="kind"><option value="text">Texto livre</option>${tpls.length ? '<option value="tpl">Template aprovado</option>' : ''}</select></label>
      <div id="ktext"><label class="field">Mensagem<textarea class="input" id="body">${esc(Z.$('#txt', S.root)?.value || '')}</textarea></label>
        <p class="small muted">Texto livre só é entregue se o cliente tiver escrito nas 24h anteriores ao envio. Para lembretes mais distantes, use template.</p></div>
      <div id="ktpl" class="hidden stack"><select class="input" id="tpl">${Z.options(tpls, tpls[0]?.id)}</select><div class="stack" id="tparams"></div></div>
      <div class="row"><span class="spacer"></span><button class="btn primary" id="go">Agendar</button></div>`, { center: true });
    const sync = () => {
      const isT = m.el.querySelector('#kind').value === 'tpl';
      m.el.querySelector('#ktext').classList.toggle('hidden', isT); m.el.querySelector('#ktpl').classList.toggle('hidden', !isT);
      if (isT) m.el.querySelector('#tparams').innerHTML = templateFields(tpls.find(x => x.id === +m.el.querySelector('#tpl').value));
    };
    m.el.querySelector('#kind').onchange = sync; m.el.querySelector('#tpl').onchange = sync;
    m.el.querySelector('#go').onclick = Z.guard(async () => {
      const isT = m.el.querySelector('#kind').value === 'tpl';
      await Z.api(`/conversations/${S.cur.id}/schedule`, { body: {
        sendAt: new Date(m.el.querySelector('#when').value).toISOString(),
        body: isT ? null : m.el.querySelector('#body').value.trim(),
        templateId: isT ? +m.el.querySelector('#tpl').value : null,
        params: isT ? Z.$$('[data-p]', m.el).map(i => i.value) : [] } });
      m.close(); Z.toast('Mensagem agendada.');
    });
  }

  async function renderSide() {
    const c = S.cur; const side = Z.$('#side', S.root);
    let contact = null;
    try { contact = await Z.api('/contacts/' + c.contact_id); } catch { /* sem permissão para detalhes */ }
    const otherTags = Z.lookups.tags.filter(t => !c.tags.some(x => x.id === t.id));
    side.innerHTML = `
      <div class="sidetop"><button class="btn" id="closeside">‹ Voltar</button><strong>Detalhes</strong></div>
      <div class="contact">${Z.avatar(c.contact_name || c.wa_id, c.wa_id)}<h2>${esc(c.contact_name || 'Sem nome')}</h2>
        <span class="muted">${esc(Z.phone(c.wa_id))}</span>
        ${Z.can('contatos.editar') ? '<button class="btn sm" id="editc">Editar contato</button>' : ''}</div>
      <section><h3>Atendimento</h3>
        <div class="kv"><span>Status</span><span>${Z.STATUS[c.status]}</span><span>Responsável</span><span>${esc(c.assignee_name || '—')}</span>
          <span>Setor</span><span>${esc(c.department_name || '—')}</span><span>Aberto</span><span>${Z.fmtDateTime(c.created_at)}</span></div>
        <label class="field">Prioridade<select class="input" id="prio">${Object.entries(Z.PRIO).map(([k, v]) => `<option value="${k}" ${k === c.priority ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      </section>
      <section><h3>Etiquetas</h3><div class="row wrap" id="tags">${c.tags.map(t => Z.chip(t, true)).join('') || '<span class="muted small">Nenhuma</span>'}</div>
        <div class="row"><select class="input" id="addtag">${Z.options(otherTags, '', 'name', 'Adicionar etiqueta…')}<option value="new">+ Criar nova</option></select></div></section>
      ${Z.can('crm.usar') ? `<section><h3>Oportunidades</h3>
        ${(contact?.deals || []).map(d => `<a href="#/crm/${d.id}" class="row small"><span>${esc(d.title)}</span><span class="spacer"></span><span>${Z.money(d.value_cents)}</span></a><span class="muted small">${esc(d.stage_name)}</span>`).join('') || '<span class="muted small">Nenhuma ainda</span>'}
        <div class="row"><button class="btn sm" id="newdeal">Nova oportunidade</button><button class="btn sm" id="newfu">Follow-up</button></div></section>` : ''}
      ${contact?.notes ? `<section><h3>Observações</h3><p class="small" style="margin:0;white-space:pre-wrap">${esc(contact.notes)}</p></section>` : ''}
      <section><h3>Histórico de atendimentos</h3>
        ${(contact?.conversations || []).filter(x => x.id !== c.id).slice(0, 8).map(h => `<a href="#/inbox/${h.id}" class="small">#${h.id} · ${Z.fmtDate(h.created_at)} · ${Z.STATUS[h.status]}${h.assignee_name ? ' · ' + esc(h.assignee_name) : ''}</a>`).join('') || '<span class="muted small">Primeiro atendimento</span>'}
      </section>`;

    Z.$('#closeside', side).onclick = () => Z.$('#ibx', S.root).classList.remove('showside');
    Z.$('#prio', side).onchange = Z.guard(async (e) => { S.cur = await Z.api(`/conversations/${c.id}/priority`, { body: { priority: e.target.value } }); load(); });
    const saveTags = async (ids) => { S.cur = await Z.api(`/conversations/${c.id}/tags`, { method: 'PUT', body: { tagIds: ids } }); renderSide(); load(); };
    Z.$('#addtag', side).onchange = Z.guard(async (e) => {
      let id = e.target.value;
      if (id === 'new') { const name = await Z.prompt('Nova etiqueta', { label: 'Nome' }); if (!name) return renderSide(); id = (await Z.api('/tags', { body: { name } })).id; Z.lookups.tags = await Z.api('/tags'); }
      if (id) await saveTags([...c.tags.map(t => t.id), +id]);
    });
    Z.$$('[data-rm-tag]', side).forEach(b => b.onclick = Z.guard(() => saveTags(c.tags.map(t => t.id).filter(t => t !== +b.dataset.rmTag))));
    Z.$('#editc', side)?.addEventListener('click', () => Z.views.contacts.editDialog(contact, () => open(c.id)));
    Z.$('#newdeal', side)?.addEventListener('click', () => Z.views.crm.newDealDialog({ contactId: c.contact_id, title: c.contact_name || '' }, () => renderSide()));
    Z.$('#newfu', side)?.addEventListener('click', () => Z.views.crm.followupDialog({ contactId: c.contact_id }, () => renderSide()));
  }

  function onMessage({ conversation, message }) {
    if (S.cur && conversation.id === S.cur.id && message.direction === 'out' && message.author_id && S.ia?.agente && S.ia.estado !== 'humano') { S.ia.estado = 'humano'; pintarIA(); }
    if (S.cur && conversation.id === S.cur.id) {
      const ja = S.msgs.findIndex(m => m.id === message.id);   // áudio transcrito volta como atualização da mesma mensagem
      if (ja < 0) S.msgs.push(message); else S.msgs[ja] = { ...S.msgs[ja], ...message };
      renderMsgs(true);
      const wasOpen = S.cur.window_open;
      S.cur = conversation;
      if (message.direction === 'in') { Z.api(`/conversations/${conversation.id}/read`, { method: 'POST' }).catch(() => {}); if (!wasOpen) renderChat(); }
    }
    onConvEvent({ conversation });
  }

  function onConvEvent({ conversation }) {
    if (S.cur && conversation.id === S.cur.id) {
      const statusChanged = conversation.status !== S.cur.status || conversation.assignee_id !== S.cur.assignee_id;
      S.cur = conversation;
      if (statusChanged) { renderChat(); renderSide(); }
    }
    clearTimeout(S.reloadT); S.reloadT = setTimeout(load, 300);
  }

  return { mount, unmount, open };
})();
