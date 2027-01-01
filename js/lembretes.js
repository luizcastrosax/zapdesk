// Lembretes grátis (só administrador): mensagem pronta, enviada pelo app do WhatsApp Business com um toque.
(() => {
  const { esc } = Z;
  const chamar = async (rota, body = {}) => {
    const r = await fetch(Z.API.replace('/zapdesk-api/api', '/zapdesk-lembretes/') + rota, { method: 'POST', keepalive: true, headers: { Authorization: 'Bearer ' + Z.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Não foi possível agora. Tente de novo.');
    return d;
  };
  const link = (x) => `https://wa.me/${String(x.wa_id).replace(/\D/g, '')}?text=${encodeURIComponent(x.texto)}`;
  const quando = (t) => new Date(t).toLocaleString('pt-BR', { timeZone: 'America/Maceio', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const nome = (x) => x.cliente || Z.phone(x.wa_id);
  let raiz = null, D = null, vivo = false;

  const cartao = (x) => `<article class="card pad lem" data-c="${esc(x.chave)}"><div class="row"><b>${esc(nome(x))}</b><span class="spacer"></span><span class="chip">${esc(x.titulo)}</span></div>
    <p>${esc(x.texto)}</p>
    <a class="btn primary" data-abrir href="${esc(link(x))}" target="_blank" rel="noopener">Abrir no WhatsApp</a>
    <div class="row"><button class="btn sm" data-pular>Pular este</button><button class="btn sm" data-nunca="${x.contact_id}">Nunca mais lembrar</button><span class="spacer"></span><a class="btn ghost sm" href="#/inbox/${x.conversation_id}">Ver conversa</a></div></article>`;
  const aberto = (x) => `<article class="card pad lem" data-c="${esc(x.chave)}"><div class="row"><b>${esc(nome(x))}</b><span class="spacer"></span><span class="chip">Falta confirmar</span></div>
    <div class="row"><button class="btn sm primary" data-conf>Já enviei</button><a class="btn sm" href="${esc(link(x))}" target="_blank" rel="noopener">Abrir de novo</a><button class="btn sm" data-voltar>Não enviei</button></div></article>`;

  function desenhar() {
    if (!vivo) return;
    const { devidos: d, abertos: a, agenda, pessoas, auto } = D;
    Z.app.setBadge('lembretes', d.length);
    raiz.innerHTML = `<div class="page lem-tela"><div class="pagehead"><h1>Lembretes</h1></div>
      <p class="muted">Mensagens prontas, sem custo. Toque em Abrir no WhatsApp e envie pelo número da iGreen, sem mudar o começo do texto.</p>
      <label class="card pad row lem-auto"><input type="checkbox" id="lem-auto" ${auto ? 'checked' : ''}><span><b>Agente envia sozinho quando for grátis</b><br><span class="muted small">Só para quem falou com a gente nas últimas 24h, das 8h às 20h. O resto fica nesta lista.</span></span></label>
      ${a.length ? `<h2>Você abriu, falta confirmar (${a.length})</h2>${a.map(aberto).join('')}` : ''}
      <h2>Para enviar agora (${d.length})</h2>${d.map(cartao).join('') || '<p class="muted">Nada para enviar agora.</p>'}
      ${agenda.length ? `<h2>Próximos avisos do Summit</h2>${agenda.map(g => `<article class="card pad lem"><b>${esc(quando(g.quando))}</b><p>${esc(g.modelo.replace('{nome}', ', [nome]'))}</p></article>`).join('')}
        <details class="card pad"><summary><b>Quem vai receber (${pessoas.length})</b></summary>${pessoas.map(p => `<div class="row lem-p"><span>${esc(nome(p))}<br><span class="muted small">${p.anuncio ? 'Veio do anúncio' : 'Seu convidado'}</span></span><span class="spacer"></span><button class="btn sm" data-nunca="${p.contact_id}">Tirar</button></div>`).join('')}</details>` : ''}</div>`;
    Z.$('#lem-auto').onchange = async (e) => {
      const c = e.target; c.disabled = true;
      try { const r = await chamar('auto', { ligado: c.checked }); D.auto = r.auto; Z.toast(r.auto ? 'Envio automático ligado.' : 'Envio automático desligado.'); }
      catch (err) { c.checked = !c.checked; Z.toast(err.message, 'warn'); } finally { c.disabled = false; }
    };
  }
  async function carregar() {
    try { D = await chamar('listar'); desenhar(); }
    catch (e) { if (vivo) raiz.innerHTML = `<div class="page lem-tela"><div class="pagehead"><h1>Lembretes</h1></div><p class="err">${esc(e.message)}</p><button class="btn" id="lem-re">Tentar de novo</button></div>`, Z.$('#lem-re').onclick = carregar; }
  }
  const agir = async (rota, body, msg) => { try { await chamar(rota, body); if (msg) Z.toast(msg); } catch (e) { Z.toast(e.message, 'warn'); } await carregar(); };
  async function clique(e) {
    const art = e.target.closest('[data-c]'), chave = art?.dataset.c, b = e.target.closest('button,a');
    if (!b) return;
    if ('abrir' in b.dataset) return void agir('abrir', { chave });   // o link abre o WhatsApp ao mesmo tempo
    if ('pular' in b.dataset) return agir('pular', { chave }, 'Lembrete pulado.');
    if ('conf' in b.dataset) return agir('confirmar', { chave }, 'Marcado como enviado.');
    if ('voltar' in b.dataset) return agir('voltar', { chave });
    if (b.dataset.nunca && await Z.confirm('Esta pessoa não recebe mais nenhum lembrete, nem do Summit. Confirmar?')) return agir('nunca', { contact_id: +b.dataset.nunca }, 'Pessoa retirada dos lembretes.');
  }
  const voltou = () => { if (!document.hidden && vivo) carregar(); };
  Z.views.lembretes = {
    mount(el) { raiz = el; vivo = true; el.innerHTML = '<div class="page lem-tela"><p class="muted">Abrindo…</p></div>'; el.onclick = clique; document.addEventListener('visibilitychange', voltou); carregar(); },
    unmount() { vivo = false; document.removeEventListener('visibilitychange', voltou); },
  };
})();
