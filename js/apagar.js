// Apagar conversas (só administrador): uma pelo cabeçalho do chat ou várias pela lista. Sempre mostra a lista antes.
Z.apagar = (() => {
  const { esc } = Z;
  const chamar = async (rota, body = {}) => {
    const r = await fetch(Z.API.replace('/zapdesk-api/api', '/zapdesk-apagar/') + rota, { method: 'POST', headers: { Authorization: 'Bearer ' + Z.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Não foi possível apagar.');
    return d;
  };
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

  // Mostra exatamente o que será apagado. Resolve true se apagou.
  const confirmar = async (ids) => {
    const lista = await chamar('previa', { ids });
    if (!lista.length) throw new Error('Essas conversas já não existem.');
    const reais = lista.filter(x => !x.treino), msgs = lista.reduce((s, x) => s + x.mensagens, 0), arqs = lista.reduce((s, x) => s + x.arquivos, 0), cad = lista.filter(x => x.cadastro && !x.treino).length;
    return new Promise((resolve) => {
      const m = Z.overlay(`<header><h2>Apagar ${plural(lista.length, 'conversa', 'conversas')}?</h2>${Z.closeBtn}</header>
        <p class="small">${plural(msgs, 'mensagem', 'mensagens')} e ${plural(arqs, 'arquivo', 'arquivos')}. Não dá para desfazer.</p>
        <div class="ap-lista">${lista.map(x => `<div><b>${esc(x.nome)}</b><span class="muted small">#${x.id} · ${esc(x.canal)} · ${plural(x.mensagens, 'mensagem', 'mensagens')}</span>${x.treino ? '' : '<span class="chip prio-high">Cliente real</span>'}</div>`).join('')}</div>
        ${reais.length ? `<p class="small"><b>Atenção:</b> ${reais.length === 1 ? 'há 1 conversa' : `há ${reais.length} conversas`} de cliente real${cad ? `, ${plural(cad, 'com cadastro iGreen não concluído', 'com cadastro iGreen não concluído')}` : ''}. A IA perde a memória dela. O contato continua no CRM e as mensagens continuam no WhatsApp do celular.</p>
          <label class="field">Digite APAGAR para confirmar<input class="input" id="ap-conf" autocomplete="off" autocapitalize="characters"></label>` : ''}
        <div class="err" id="ap-err"></div>
        <div class="row"><span class="spacer"></span><button class="btn" data-close>Voltar</button><button class="btn danger" id="ap-ok" ${reais.length ? 'disabled' : ''}>Apagar</button></div>`, { center: true });
      const bt = m.el.querySelector('#ap-ok'), conf = m.el.querySelector('#ap-conf'), ov = m.el.closest('.overlay');
      let fim = false; const sair = (v) => { if (!fim) { fim = true; obs.disconnect(); resolve(v); } };
      const obs = new MutationObserver(() => { if (!ov.isConnected) sair(false); }); obs.observe(document.body, { childList: true });
      if (conf) conf.oninput = () => { bt.disabled = conf.value.trim().toUpperCase() !== 'APAGAR'; };
      bt.onclick = async () => {
        bt.disabled = true; bt.textContent = 'Apagando…';
        try {
          const r = await chamar('apagar', { ids: lista.map(x => x.id), confirmacao: reais.length ? 'APAGAR' : '' });
          Z.toast(`${plural(r.apagadas, 'conversa apagada', 'conversas apagadas')}.${r.arquivos_com_falha ? ` ${plural(r.arquivos_com_falha, 'arquivo não pôde', 'arquivos não puderam')} ser removido.` : ''}`);
          sair(true); m.close();
        } catch (e) { m.el.querySelector('#ap-err').textContent = e.message; bt.disabled = false; bt.textContent = 'Apagar'; }
      };
    });
  };
  return { confirmar, testes: () => chamar('testes') };
})();
