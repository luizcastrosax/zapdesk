// Radar Horizontal · avisos no celular (Web Push)
// Chamada pelo banco (gatilhos em hz_mensagens e hz_leads, via pg_net), com o segredo x-hz-segredo.
// Eventos: { tipo: "msg" | "lead" | "orcamento" | "solicitacao" | "op", id }
//   msg do cliente   -> vendedor dono do cliente + admins
//   msg da equipe    -> admins + vendedor dono do cliente (menos quem escreveu; ex.: a fábrica mandou o mockup)
//   lead / orçamento -> admins (menos o vendedor que fez)
//   solicitacao      -> admins (pedido do comercial para a fábrica)
//   op pronta        -> vendedor do pedido + admins
//   cadastro         -> Luiz (admin): a IA juntou fatura, documento e e-mail; falta preencher o link da iGreen
//   zap              -> vendedor que recebeu a conversa do WhatsApp (a IA do ZapDesk passou para ele)
// O admin liga/desliga cada tipo em Admin → Avisos (hz_config.avisos_admin).
import { createClient } from "npm:@supabase/supabase-js@2";
import { enviar, type ChaveVapid } from "./webpush.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const reais = (v: number) => "R$ " + Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const primeiro = (n?: string | null) => (n || "").trim().split(/\s+/)[0] || "Vendedor";
const corta = (t: string, n = 140) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

Deno.serve(async (req) => {
  const adm = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  try {
    const { data: cofre } = await adm.from("config_privada").select("chave,valor").in("chave", ["push_segredo", "vapid_privada", "vapid_publica"]);
    const cf: Record<string, string> = Object.fromEntries((cofre ?? []).map((c: { chave: string; valor: string }) => [c.chave, c.valor]));
    if (!cf.push_segredo || req.headers.get("x-hz-segredo") !== cf.push_segredo) return json({ ok: false }, 401);
    if (!cf.vapid_privada || !cf.vapid_publica) return json({ ok: false, erro: "chaves VAPID ausentes" }, 412);
    const vapid: ChaveVapid = { publica: cf.vapid_publica, privadaJwk: JSON.parse(cf.vapid_privada), contato: "mailto:lojashorizontal@outlook.com" };

    const ev = await req.json();
    const { data: cfgAv } = await adm.from("hz_config").select("valor").eq("chave", "avisos_admin").maybeSingle();
    let av: Record<string, boolean> = { cliente: true, vendedor_msg: true, lead: true, orcamento: true };
    try { av = { ...av, ...JSON.parse(cfgAv?.valor || "{}") }; } catch (_) { /* padrão */ }
    const { data: admins } = await adm.from("hz_perfis").select("id").eq("papel", "admin");
    const idsAdmin = (admins ?? []).map((a: { id: string }) => a.id);
    const nomeDe = async (id?: string | null) => id ? primeiro((await adm.from("hz_perfis").select("nome").eq("id", id).maybeSingle()).data?.nome) : "Equipe";

    let para: string[] = [], aviso: { title: string; body: string; url: string; tag: string } | null = null;
    if (ev.tipo === "msg") {
      const { data: m } = await adm.from("hz_mensagens").select("id,lead_id,autor,perfil,tipo,texto").eq("id", ev.id).maybeSingle();
      if (!m) return json({ ok: true, nada: "mensagem" });
      const { data: l } = await adm.from("hz_leads").select("id,nome,owner").eq("id", m.lead_id).maybeSingle();
      if (!l) return json({ ok: true, nada: "lead" });
      const url = `./#conversa/${l.id}`;
      if (m.autor === "cliente") {
        para = [l.owner, ...(av.cliente ? idsAdmin : [])];
        aviso = { title: `💬 ${l.nome}`, body: corta(m.texto), url, tag: `conv-${l.id}` };
      } else {
        if (m.tipo === "orcamento") return json({ ok: true, nada: "sem aviso" });  // orçamento tem aviso próprio
        para = [...(av.vendedor_msg ? idsAdmin : []), l.owner].filter((a) => a !== m.perfil);
        aviso = { title: `${await nomeDe(m.perfil)} → ${l.nome}`, body: corta(m.texto), url, tag: `conv-${l.id}` };
      }
    } else if (ev.tipo === "lead" || ev.tipo === "orcamento") {
      if (!av[ev.tipo]) return json({ ok: true, nada: "desligado" });
      const { data: l } = await adm.from("hz_leads").select("id,nome,owner,orcamento_num,valor_pedido,itens,segmento").eq("id", ev.id).maybeSingle();
      if (!l) return json({ ok: true, nada: "lead" });
      const vend = await nomeDe(l.owner);
      para = idsAdmin.filter((a) => a !== l.owner);
      if (ev.tipo === "lead") aviso = { title: "📋 Cliente novo no CRM", body: `${vend} puxou ${l.nome}${l.segmento ? " · " + l.segmento : ""}`, url: "./#crm", tag: `lead-${l.id}` };
      else {
        const abaixo = (l.itens ?? []).filter((i: { sugerido?: number; valor_unit?: number }) => i.sugerido && i.valor_unit != null && i.valor_unit < i.sugerido - 0.004).length;
        aviso = { title: `🧾 ${vend} enviou orçamento ${l.orcamento_num ?? ""}`, body: `${l.nome}: ${reais(l.valor_pedido)}${abaixo ? ` · ⚠️ ${abaixo} item(ns) abaixo do preço sugerido` : ""}`, url: `./#conversa/${l.id}`, tag: `orc-${l.id}` };
      }
    } else if (ev.tipo === "solicitacao") {
      const { data: x } = await adm.from("hz_fab_solicitacoes").select("id,cliente,tipo,texto,criado_por").eq("id", ev.id).maybeSingle();
      if (!x) return json({ ok: true, nada: "solicitacao" });
      const tipos: Record<string, string> = { mockup: "mockup / arte", ajuste_arte: "ajuste na arte", producao: "recado para a produção" };
      para = idsAdmin.filter((a) => a !== x.criado_por);
      aviso = { title: `🏭 ${await nomeDe(x.criado_por)} pediu ${tipos[x.tipo] ?? x.tipo}`, body: corta(`${x.cliente ?? ""}: ${x.texto}`), url: "./#fabrica", tag: `sol-${x.id}` };
    } else if (ev.tipo === "op") {
      const { data: o } = await adm.from("hz_ops").select("id,numero,cliente,vendedor,lead_id,total_pecas").eq("id", ev.id).maybeSingle();
      if (!o) return json({ ok: true, nada: "op" });
      para = [o.vendedor, ...idsAdmin];
      aviso = { title: `✅ Pedido pronto: ${o.cliente}`, body: `${o.numero} · ${o.total_pecas} peças. Combine a entrega com o cliente.`, url: o.lead_id ? `./#conversa/${o.lead_id}` : "./#crm", tag: `op-${o.id}` };
    } else if (ev.tipo === "zap") {
      if (!ev.perfil) return json({ ok: true, nada: "sem vendedor" });
      para = [String(ev.perfil)];
      aviso = { title: `💬 WhatsApp: ${corta(String(ev.cliente || "cliente"), 40)} é seu`, body: ev.ia ? corta(`${ev.ia} passou para você. ${ev.motivo || ""}`) : "Novo atendimento do WhatsApp para você. Toque para abrir.", url: `https://luizcastrosax.github.io/zapdesk/#/inbox/${Number(ev.conv) || ""}`, tag: `zap-${Number(ev.conv) || 0}` };
    } else if (ev.tipo === "cadastro") {
      if (!ev.perfil) return json({ ok: true, nada: "sem perfil" });
      para = [String(ev.perfil)];
      aviso = { title: "🔔 Preencher cadastro agora", body: `Preencher cadastro do cliente ${corta(String(ev.cliente || "novo"), 60)} agora. Toque para abrir.`, url: `https://luizcastrosax.github.io/zapdesk/#/inbox/${Number(ev.conv) || ""}`, tag: `cad-${Number(ev.conv) || 0}` };
    } else if (ev.tipo === "lembrete") {
      if (!ev.perfil) return json({ ok: true, nada: "sem perfil" });
      const n = Number(ev.n) || 1, q = `${n} ${n === 1 ? "mensagem pronta" : "mensagens prontas"}`;
      para = [String(ev.perfil)];
      aviso = { title: ev.summit ? "📣 Hora de avisar o Summit" : "⏰ Lembretes de hoje", body: `${q} para enviar. Toque para abrir a lista.`, url: "https://luizcastrosax.github.io/zapdesk/#/lembretes", tag: ev.summit ? "lem-summit" : "lem-dia" };
    } else return json({ ok: false, erro: "evento desconhecido" }, 400);

    para = [...new Set(para.filter(Boolean))];
    if (!para.length || !aviso) return json({ ok: true, enviados: 0 });
    const { data: insc } = await adm.from("hz_push").select("endpoint,p256dh,auth,perfil").in("perfil", para);
    let ok = 0; const mortas: string[] = [];
    await Promise.all((insc ?? []).map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
      try {
        const st = await enviar(s, aviso, vapid);
        if (st === 404 || st === 410) mortas.push(s.endpoint); else if (st < 300) ok++;
      } catch (_) { /* um aparelho com problema não derruba os outros */ }
    }));
    if (mortas.length) await adm.from("hz_push").delete().in("endpoint", mortas);
    return json({ ok: true, enviados: ok, removidas: mortas.length });
  } catch (e) {
    return json({ ok: false, erro: String((e as Error).message ?? e) }, 500);
  }
});

