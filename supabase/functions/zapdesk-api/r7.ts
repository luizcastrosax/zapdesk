import type { Hono, Context } from 'npm:hono@4.6.14';
import * as C from './core.ts';
import * as net from './net.ts';
import { tick } from './scheduler.ts';
const { all, get, fail, hasPerm, audit, emit, emitConversation } = C;
export default function (app: Hono, h: { auth: (c: Context, perm?: string) => Promise<any>; body: (c: Context) => Promise<any>; q: (c: Context) => Record<string, string> }) {
  const { auth, body, q } = h;
// ============ WhatsApp: webhook, mídia, simulador ============
app.get('/webhook/whatsapp', async (c) => {
  const s = await C.settings();
  if (c.req.query('hub.mode') === 'subscribe' && c.req.query('hub.verify_token') === s.wa_verify_token) return c.text(c.req.query('hub.challenge') || '');
  return c.text('forbidden', 403);
});
function extractBody(m: any) {
  switch (m.type) {
    case 'text': return m.text?.body;
    case 'button': return m.button?.text;
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title;
    case 'location': return `📍 ${m.location?.name || ''} https://maps.google.com/?q=${m.location?.latitude},${m.location?.longitude}`;
    case 'image': case 'video': case 'document': case 'audio': case 'sticker': return m[m.type]?.caption || m[m.type]?.filename || null;
    case 'contacts': return `Contato compartilhado: ${m.contacts?.[0]?.name?.formatted_name || ''}`;
    case 'reaction': return `Reagiu ${m.reaction?.emoji || ''}`;
    default: return `[${m.type}]`;
  }
}
async function processWebhook(payload: any) {
  for (const entry of payload.entry || []) for (const change of entry.changes || []) {
    const v = change.value || {};
    const channel = await get('select * from channels where phone_number_id = ? and active = 1', v.metadata?.phone_number_id);
    if (!channel) { console.warn('[webhook] número não cadastrado:', v.metadata?.phone_number_id); continue; }
    const names = Object.fromEntries((v.contacts || []).map((ct: any) => [ct.wa_id, ct.profile?.name]));
    for (const m of v.messages || []) {
      try {
        const mediaId = m[m.type]?.id;
        await C.handleInbound({ channel, from: m.from, name: names[m.from], waMessageId: m.id, type: m.type, body: extractBody(m),
          mediaUrl: mediaId ? `/api/media/${channel.id}/${mediaId}` : null, mime: m[m.type]?.mime_type || null });
        await C.wa.markRead(channel, m.id);
      } catch (e) { console.error('[webhook]', e); }
    }
    for (const s of v.statuses || []) await C.updateMessageStatus(s.id, s.status, s.errors?.[0]?.title);
  }
  await C.flushEmits();
}
app.post('/webhook/whatsapp', async (c) => {
  const raw = new Uint8Array(await c.req.arrayBuffer());
  if (!(await C.validSignature(raw, c.req.header('x-hub-signature-256')))) return c.text('invalid signature', 401);
  let payload: any; try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return c.text('ok'); }
  // Responde rápido à Meta e processa em segundo plano.
  // @ts-ignore EdgeRuntime existe no Supabase
  EdgeRuntime.waitUntil(processWebhook(payload));
  return c.text('ok');
});
app.get('/api/media/:channelId/:mediaId', async (c) => {
  await auth(c);
  const ch = await get('select * from channels where id = ?', +c.req.param('channelId'));
  if (!ch || C.isSimulated(ch)) throw fail(404, 'mídia indisponível');
  const meta: any = await net.graphFetch(ch.access_token, c.req.param('mediaId')).then(x => x.json());
  if (!meta.url) throw fail(404, 'mídia expirada');
  const file = await net.graphFetch(ch.access_token, meta.url);
  return new Response(file.body, { headers: { 'Content-Type': meta.mime_type || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400' } });
});
app.post('/api/simulate/inbound', async (c) => {
  await auth(c, 'admin.configurar'); const b = await body(c);
  const channel = await get('select * from channels where id = ?', +b.channelId || (await get('select min(id) id from channels')).id);
  if (!channel) throw fail(400, 'canal inválido');
  const from = C.normalizePhone(b.from);
  if (!from) throw fail(400, 'telefone inválido');
  const r = await C.handleInbound({ channel, from, name: b.name, waMessageId: `simin.${Date.now()}.${Math.random().toString(36).slice(2)}`, body: b.body || 'Olá!' });
  return c.json(r || { ignored: true });
});


// ============ Agendador (chamado pelo pg_cron a cada minuto) ============
app.post('/cron/tick', async (c) => {
  if (c.req.header('x-cron-secret') !== (await C.settings()).cron_secret) return c.text('forbidden', 403);
  return c.json(await tick());
});

}
