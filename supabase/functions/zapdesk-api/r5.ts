import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ Relatórios ============
const MIN = (a: string, b: string) => `round((avg(extract(epoch from (${b} - ${a}))) / 60)::numeric, 1)`;
async function report(f: Record<string, string>) {
  const today = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const to = f.to || today;
  const from = f.from || new Date(Date.now() - 3 * 3600e3 - 29 * 864e5).toISOString().slice(0, 10);
  const P = [`${from}T00:00:00-03:00`, `${to}T23:59:59-03:00`];
  const btw = 'between ?::timestamptz and ?::timestamptz';
  const kpi = await get(`select count(*) total, count(*) filter (where status = 'resolved') resolved,
      ${MIN('created_at', 'first_response_at')} avg_first_response_min, ${MIN('created_at', 'resolved_at')} avg_resolution_min,
      round(avg(rating)::numeric, 2) avg_rating from conversations where created_at ${btw}`, ...P);
  const msgs = await get(`select count(*) filter (where direction = 'in') inbound, count(*) filter (where direction = 'out') outbound from messages where created_at ${btw}`, ...P);
  const live = await get(`select count(*) filter (where status = 'queued') queued, count(*) filter (where status = 'open') open,
      count(*) filter (where status = 'pending') pending,
      coalesce(round(extract(epoch from now() - min(created_at) filter (where status = 'queued')) / 60), 0) oldest_queue_min from conversations`);
  live.online = (await get("select count(*) n from users where status = 'online' and active = 1 and last_seen_at > now() - interval '3 minutes'")).n;
  const byDay = await all(`select to_char(created_at at time zone '${C.TZ}', 'YYYY-MM-DD') as day, count(*) total, count(*) filter (where status = 'resolved') resolved
      from conversations where created_at ${btw} group by 1 order by 1`, ...P);
  const byHour = await all(`select extract(hour from created_at at time zone '${C.TZ}')::int as hour, count(*) n
      from messages where direction = 'in' and created_at ${btw} group by 1 order by 1`, ...P);
  const byAgent = await all(`select u.id, u.name, u.status, count(c.id) handled, count(c.id) filter (where c.status = 'resolved') resolved,
      ${MIN('c.created_at', 'c.first_response_at')} avg_first_response_min, ${MIN('c.created_at', 'c.resolved_at')} avg_resolution_min,
      round(avg(c.rating)::numeric, 2) avg_rating,
      (select count(*) from conversations o where o.assignee_id = u.id and o.status in ('open','pending')) open_now,
      (select count(*) from messages m where m.author_id = u.id and m.direction = 'out' and m.created_at ${btw}) sent_messages
    from users u left join conversations c on c.assignee_id = u.id and c.created_at ${btw}
    where u.active = 1 group by u.id order by handled desc`, ...P, ...P);
  const byChannel = await all(`select ch.name, count(c.id) total from channels ch left join conversations c on c.channel_id = ch.id and c.created_at ${btw} group by ch.id order by total desc`, ...P);
  const byDepartment = await all(`select coalesce(d.name, 'Sem setor') as name, count(c.id) total from conversations c left join departments d on d.id = c.department_id
      where c.created_at ${btw} group by 1 order by total desc`, ...P);
  const byTag = await all(`select t.name, t.color, count(*) total from conversation_tags x join tags t on t.id = x.tag_id join conversations c on c.id = x.conversation_id
      where c.created_at ${btw} group by t.id order by total desc`, ...P);
  const funnel = await all(`select s.id, s.name, s.kind, s.probability, count(d.id) deals, coalesce(sum(d.value_cents), 0) value_cents
      from stages s left join deals d on d.stage_id = s.id where s.pipeline_id = (select min(id) from pipelines) group by s.id order by s.position`);
  const sales = await get(`select count(*) filter (where d.status = 'won' and closed_at ${btw}) won, count(*) filter (where d.status = 'lost' and closed_at ${btw}) lost,
      coalesce(sum(value_cents) filter (where d.status = 'won' and closed_at ${btw}), 0) won_cents,
      coalesce(sum(value_cents) filter (where d.status = 'open'), 0) open_cents,
      coalesce(sum(d.value_cents * s.probability / 100) filter (where d.status = 'open'), 0) weighted_cents
    from deals d join stages s on s.id = d.stage_id`, ...P, ...P, ...P);
  sales.win_rate = sales.won + sales.lost ? Math.round((sales.won / (sales.won + sales.lost)) * 100) : null;
  const lostReasons = await all(`select coalesce(lost_reason, '(sem motivo)') as reason, count(*) n from deals where status = 'lost' and closed_at ${btw} group by 1 order by n desc limit 8`, ...P);
  const sellers = await all(`select u.name, count(*) filter (where d.status = 'won') won, coalesce(sum(d.value_cents) filter (where d.status = 'won'), 0) won_cents
      from deals d join users u on u.id = d.owner_id where d.closed_at ${btw} group by u.id order by won_cents desc`, ...P);
  const campaigns = await get(`select count(distinct k.id) campaigns, count(r.id) recipients, count(r.id) filter (where r.status in ('sent','delivered','read')) sent,
      count(r.id) filter (where r.status = 'read') read, count(r.id) filter (where r.status = 'failed') failed
    from campaigns k left join campaign_recipients r on r.campaign_id = k.id where k.created_at ${btw}`, ...P);
  const followups = await get(`select count(*) filter (where done = 0 and due_at < now()) overdue, count(*) filter (where done = 0) open, count(*) filter (where done = 1) done from followups`);
  return { period: { from, to }, kpi: { ...kpi, ...msgs }, live, byDay, byHour, byAgent, byChannel, byDepartment, byTag, funnel, sales, lostReasons, sellers, campaigns, followups, P };
}
app.get('/api/reports/dashboard', async (c) => { await auth(c, 'relatorios.ver'); const r: any = await report(q(c)); delete r.P; return c.json(r); });
app.get('/api/reports/export', async (c) => {
  await auth(c, 'relatorios.ver');
  const { P, period } = await report(q(c));
  const rows = await all(`select c.id, ct.name contato, ct.wa_id telefone, ch.name canal, d.name setor, u.name atendente, c.status, c.priority prioridade,
      c.created_at aberto_em, c.first_response_at primeira_resposta, c.resolved_at encerrado_em, c.rating avaliacao,
      (select string_agg(t.name, ', ') from conversation_tags x join tags t on t.id = x.tag_id where x.conversation_id = c.id) etiquetas
    from conversations c join contacts ct on ct.id = c.contact_id join channels ch on ch.id = c.channel_id
    left join departments d on d.id = c.department_id left join users u on u.id = c.assignee_id
    where c.created_at between ?::timestamptz and ?::timestamptz order by c.id`, ...P);
  return new Response(C.toCsv(rows, ['id', 'contato', 'telefone', 'canal', 'setor', 'atendente', 'status', 'prioridade', 'aberto_em', 'primeira_resposta', 'encerrado_em', 'avaliacao', 'etiquetas']), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="atendimentos_${period.from}_${period.to}.csv"` } });
});


}
