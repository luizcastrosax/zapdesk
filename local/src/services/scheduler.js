// Motor de tarefas em segundo plano (um tique a cada 10 s):
// 1) mensagens agendadas, 2) campanhas de disparo com limite de taxa,
// 3) alertas de follow-up vencido, 4) alerta de SLA de primeira resposta.
const { db, audit, nowSql } = require('../db');
const wa = require('../whatsapp/cloudApi');
const rt = require('../realtime');
const conv = require('./conversations');
const config = require('../config');

const TICK_MS = 10_000;
let running = false;

async function processScheduled() {
  const due = db.prepare("SELECT * FROM scheduled_messages WHERE status = 'pending' AND send_at <= ? ORDER BY send_at LIMIT 50").all(nowSql());
  for (const s of due) {
    const c = conv.getConversation(s.conversation_id);
    const author = s.created_by ? db.prepare('SELECT * FROM users WHERE id = ?').get(s.created_by) : null;
    try {
      const params = s.params ? JSON.parse(s.params) : [];
      const m = await conv.sendMessage(c, author, { body: s.body, templateId: s.template_id, params });
      if (m.status === 'failed') throw new Error(m.error || 'falha no envio');
      db.prepare("UPDATE scheduled_messages SET status = 'sent' WHERE id = ?").run(s.id);
    } catch (e) {
      db.prepare("UPDATE scheduled_messages SET status = 'failed', error = ? WHERE id = ?").run(e.message, s.id);
      conv.systemMessage(s.conversation_id, `Mensagem agendada não enviada: ${e.message}`);
    }
    rt.io?.to(`user:${s.created_by}`).emit('scheduled:update', { id: s.id });
  }
}

function fillParams(params, contact) {
  const first = (contact.name || '').split(' ')[0] || 'cliente';
  return params.map(p => String(p).replaceAll('{nome}', first));
}

async function processCampaigns() {
  // Ativa campanhas agendadas cujo horário chegou.
  db.prepare("UPDATE campaigns SET status = 'running', started_at = datetime('now') WHERE status = 'scheduled' AND scheduled_at <= ?").run(nowSql());
  const running = db.prepare("SELECT * FROM campaigns WHERE status = 'running'").all();
  for (const camp of running) {
    const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(camp.channel_id);
    const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(camp.template_id);
    const batch = Math.max(1, Math.ceil(camp.rate_per_min / (60_000 / TICK_MS)));
    const recips = db.prepare(`SELECT r.*, c.wa_id, c.name, c.blocked FROM campaign_recipients r JOIN contacts c ON c.id = r.contact_id
      WHERE r.campaign_id = ? AND r.status = 'pending' LIMIT ?`).all(camp.id, batch);

    for (const r of recips) {
      if (r.blocked) { db.prepare("UPDATE campaign_recipients SET status = 'skipped', error = 'contato bloqueado' WHERE id = ?").run(r.id); continue; }
      const params = fillParams(camp.params ? JSON.parse(camp.params) : [], r);
      try {
        const res = await wa.sendTemplate(channel, r.wa_id, tpl.name, tpl.language, params);
        db.prepare("UPDATE campaign_recipients SET status = ?, wa_message_id = ?, sent_at = datetime('now') WHERE id = ?")
          .run(res.simulated ? 'delivered' : 'sent', res.id || null, r.id);
        // Registra no histórico do contato sem lotar a fila.
        const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(r.contact_id);
        let c = conv.findActiveConversation(contact.id, channel.id) || conv.openConversation(contact, channel, 'pending');
        const text = tpl.preview.replace(/\{\{(\d+)\}\}/g, (_, n) => params[n - 1] ?? '');
        db.prepare(`INSERT INTO messages (conversation_id, direction, type, body, wa_message_id, status) VALUES (?, 'out', 'template', ?, ?, ?)`)
          .run(c.id, `[Campanha: ${camp.name}] ${text}`, res.id || null, res.simulated ? 'delivered' : 'sent');
        db.prepare("UPDATE conversations SET last_message_at = datetime('now'), last_message_preview = ? WHERE id = ?").run(text.slice(0, 120), c.id);
      } catch (e) {
        db.prepare("UPDATE campaign_recipients SET status = 'failed', error = ? WHERE id = ?").run(e.message, r.id);
      }
    }
    const left = db.prepare("SELECT COUNT(*) n FROM campaign_recipients WHERE campaign_id = ? AND status = 'pending'").get(camp.id).n;
    if (!left) {
      db.prepare("UPDATE campaigns SET status = 'done', finished_at = datetime('now') WHERE id = ?").run(camp.id);
      audit(camp.created_by, 'campaign_done', 'campaign', camp.id);
    }
    rt.io?.to('managers').emit('campaign:progress', { id: camp.id });
  }
}

function processFollowups() {
  const due = db.prepare(`SELECT f.*, c.name AS contact_name FROM followups f LEFT JOIN contacts c ON c.id = f.contact_id
    WHERE f.done = 0 AND f.notified = 0 AND f.due_at <= ?`).all(nowSql());
  for (const f of due) {
    db.prepare('UPDATE followups SET notified = 1 WHERE id = ?').run(f.id);
    rt.io?.to(f.owner_id ? `user:${f.owner_id}` : 'managers').emit('followup:due', f);
  }
}

const slaWarned = new Set();
function processSla() {
  const limit = nowSql(new Date(Date.now() - config.slaFirstResponseMin * 60_000));
  const late = db.prepare(`SELECT id FROM conversations WHERE status IN ('queued','open') AND first_response_at IS NULL
    AND created_at <= ?`).all(limit);
  for (const l of late) {
    if (slaWarned.has(l.id)) continue;
    slaWarned.add(l.id);
    rt.io?.to('managers').emit('sla:breach', { conversationId: l.id, minutes: config.slaFirstResponseMin });
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    await processScheduled();
    await processCampaigns();
    processFollowups();
    processSla();
  } catch (e) {
    console.error('[scheduler]', e);
  } finally {
    running = false;
  }
}

function start() {
  setInterval(tick, TICK_MS);
  setTimeout(tick, 2000);
}

module.exports = { start, tick };
