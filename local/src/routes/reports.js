// Dashboards e relatórios gerenciais. Período via ?from=AAAA-MM-DD&to=AAAA-MM-DD.
const express = require('express');
const { db } = require('../db');
const { requireAuth, requirePerm } = require('../auth');
const { wrap, toCsv } = require('./util');

const r = express.Router();
r.use(requireAuth(), requirePerm('relatorios.ver'));

function period(q) {
  const to = q.to || new Date().toISOString().slice(0, 10);
  const from = q.from || new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  return { from, to, a: from + ' 00:00:00', b: to + ' 23:59:59' };
}

const OFF = `'${Number(process.env.TZ_OFFSET_HOURS || -3)} hours'`; // relatórios no fuso local
const MIN = (a, b) => `ROUND(AVG((julianday(${b}) - julianday(${a})) * 1440), 1)`;

function build(q) {
  const p = period(q);
  const P = [p.a, p.b];
  const kpi = db.prepare(`SELECT COUNT(*) total,
      SUM(status = 'resolved') resolved,
      ${MIN('created_at', 'first_response_at')} avg_first_response_min,
      ${MIN('created_at', 'resolved_at')} avg_resolution_min,
      ROUND(AVG(rating), 2) avg_rating
    FROM conversations WHERE created_at BETWEEN ? AND ?`).get(...P);
  const msgs = db.prepare(`SELECT SUM(direction = 'in') inbound, SUM(direction = 'out') outbound
    FROM messages WHERE created_at BETWEEN ? AND ?`).get(...P);

  const live = {
    queued: db.prepare("SELECT COUNT(*) n FROM conversations WHERE status = 'queued'").get().n,
    open: db.prepare("SELECT COUNT(*) n FROM conversations WHERE status = 'open'").get().n,
    pending: db.prepare("SELECT COUNT(*) n FROM conversations WHERE status = 'pending'").get().n,
    online: db.prepare("SELECT COUNT(*) n FROM users WHERE status = 'online' AND active = 1").get().n,
    oldest_queue_min: db.prepare(`SELECT ROUND((julianday('now') - julianday(MIN(created_at))) * 1440) n FROM conversations WHERE status = 'queued'`).get().n || 0,
  };

  const byDay = db.prepare(`SELECT date(created_at, ${OFF}) day, COUNT(*) total, SUM(status = 'resolved') resolved
    FROM conversations WHERE created_at BETWEEN ? AND ? GROUP BY day ORDER BY day`).all(...P);

  const byHour = db.prepare(`SELECT CAST(strftime('%H', created_at, ${OFF}) AS INTEGER) hour, COUNT(*) n
    FROM messages WHERE direction = 'in' AND created_at BETWEEN ? AND ? GROUP BY hour ORDER BY hour`).all(...P);

  const byAgent = db.prepare(`SELECT u.id, u.name, u.status,
      COUNT(c.id) handled, SUM(c.status = 'resolved') resolved,
      ${MIN('c.created_at', 'c.first_response_at')} avg_first_response_min,
      ${MIN('c.created_at', 'c.resolved_at')} avg_resolution_min,
      ROUND(AVG(c.rating), 2) avg_rating,
      (SELECT COUNT(*) FROM conversations o WHERE o.assignee_id = u.id AND o.status IN ('open','pending')) open_now,
      (SELECT COUNT(*) FROM messages m WHERE m.author_id = u.id AND m.direction = 'out' AND m.created_at BETWEEN ? AND ?) sent_messages
    FROM users u LEFT JOIN conversations c ON c.assignee_id = u.id AND c.created_at BETWEEN ? AND ?
    WHERE u.active = 1 GROUP BY u.id ORDER BY handled DESC`).all(...P, ...P);

  const byChannel = db.prepare(`SELECT ch.name, COUNT(c.id) total FROM channels ch
    LEFT JOIN conversations c ON c.channel_id = ch.id AND c.created_at BETWEEN ? AND ? GROUP BY ch.id ORDER BY total DESC`).all(...P);
  const byDepartment = db.prepare(`SELECT COALESCE(d.name, 'Sem setor') name, COUNT(c.id) total FROM conversations c
    LEFT JOIN departments d ON d.id = c.department_id WHERE c.created_at BETWEEN ? AND ? GROUP BY c.department_id ORDER BY total DESC`).all(...P);
  const byTag = db.prepare(`SELECT t.name, t.color, COUNT(*) total FROM conversation_tags x JOIN tags t ON t.id = x.tag_id
    JOIN conversations c ON c.id = x.conversation_id WHERE c.created_at BETWEEN ? AND ? GROUP BY t.id ORDER BY total DESC`).all(...P);

  const funnel = db.prepare(`SELECT s.id, s.name, s.kind, s.probability, COUNT(d.id) deals, COALESCE(SUM(d.value_cents),0) value_cents
    FROM stages s LEFT JOIN deals d ON d.stage_id = s.id WHERE s.pipeline_id = (SELECT MIN(id) FROM pipelines)
    GROUP BY s.id ORDER BY s.position`).all();
  const sales = db.prepare(`SELECT
      SUM(status = 'won' AND closed_at BETWEEN ? AND ?) won, SUM(status = 'lost' AND closed_at BETWEEN ? AND ?) lost,
      COALESCE(SUM(CASE WHEN status = 'won' AND closed_at BETWEEN ? AND ? THEN value_cents END),0) won_cents,
      COALESCE(SUM(CASE WHEN status = 'open' THEN value_cents END),0) open_cents,
      COALESCE(SUM(CASE WHEN d.status = 'open' THEN d.value_cents * s.probability / 100 END),0) weighted_cents
    FROM deals d JOIN stages s ON s.id = d.stage_id`).get(...P, ...P, ...P);
  sales.win_rate = sales.won + sales.lost ? Math.round((sales.won / (sales.won + sales.lost)) * 100) : null;
  const lostReasons = db.prepare(`SELECT COALESCE(lost_reason,'(sem motivo)') reason, COUNT(*) n FROM deals
    WHERE status = 'lost' AND closed_at BETWEEN ? AND ? GROUP BY reason ORDER BY n DESC LIMIT 8`).all(...P);
  const sellers = db.prepare(`SELECT u.name, SUM(d.status = 'won') won, COALESCE(SUM(CASE WHEN d.status='won' THEN d.value_cents END),0) won_cents
    FROM deals d JOIN users u ON u.id = d.owner_id WHERE d.closed_at BETWEEN ? AND ? GROUP BY u.id ORDER BY won_cents DESC`).all(...P);

  const campaigns = db.prepare(`SELECT COUNT(DISTINCT k.id) campaigns, COUNT(r.id) recipients,
      SUM(r.status IN ('sent','delivered','read')) sent, SUM(r.status = 'read') read, SUM(r.status = 'failed') failed
    FROM campaigns k LEFT JOIN campaign_recipients r ON r.campaign_id = k.id WHERE k.created_at BETWEEN ? AND ?`).get(...P);

  const followups = db.prepare(`SELECT SUM(done = 0 AND due_at < datetime('now')) overdue, SUM(done = 0) open, SUM(done = 1) done FROM followups`).get();

  return { period: { from: p.from, to: p.to }, kpi: { ...kpi, ...msgs }, live, byDay, byHour, byAgent, byChannel, byDepartment, byTag, funnel, sales, lostReasons, sellers, campaigns, followups };
}

r.get('/reports/dashboard', wrap((req, res) => res.json(build(req.query))));

r.get('/reports/export', wrap((req, res) => {
  const p = period(req.query);
  const rows = db.prepare(`SELECT c.id, ct.name contato, ct.wa_id telefone, ch.name canal, d.name setor, u.name atendente, c.status,
      c.priority prioridade, c.created_at aberto_em, c.first_response_at primeira_resposta, c.resolved_at encerrado_em, c.rating avaliacao,
      (SELECT group_concat(t.name, ', ') FROM conversation_tags x JOIN tags t ON t.id = x.tag_id WHERE x.conversation_id = c.id) etiquetas
    FROM conversations c JOIN contacts ct ON ct.id = c.contact_id JOIN channels ch ON ch.id = c.channel_id
    LEFT JOIN departments d ON d.id = c.department_id LEFT JOIN users u ON u.id = c.assignee_id
    WHERE c.created_at BETWEEN ? AND ? ORDER BY c.id`).all(p.a, p.b);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="atendimentos_${p.from}_${p.to}.csv"`);
  res.send(toCsv(rows, ['id', 'contato', 'telefone', 'canal', 'setor', 'atendente', 'status', 'prioridade', 'aberto_em', 'primeira_resposta', 'encerrado_em', 'avaliacao', 'etiquetas']));
}));

module.exports = r;
