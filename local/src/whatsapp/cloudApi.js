// Cliente da WhatsApp Cloud API (Meta). Um cliente por canal/número.
// Quando o canal não tem token, opera em modo simulado: nada sai para a
// Meta e a mensagem é marcada como entregue — serve para treinar e testar.
const crypto = require('crypto');
const config = require('../config');

function isSimulated(channel) {
  return !channel.access_token || !channel.phone_number_id || String(channel.phone_number_id).startsWith('SIMULADO');
}

async function call(channel, path, body) {
  const url = `https://graph.facebook.com/${config.wa.graphVersion}/${path}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${channel.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.code = json?.error?.code;
    throw err;
  }
  return json;
}

async function sendText(channel, to, text) {
  if (isSimulated(channel)) return { simulated: true, id: `sim.${crypto.randomUUID()}` };
  const r = await call(channel, `${channel.phone_number_id}/messages`, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text',
    text: { preview_url: true, body: text },
  });
  return { id: r.messages?.[0]?.id };
}

async function sendTemplate(channel, to, name, language, params = []) {
  if (isSimulated(channel)) return { simulated: true, id: `sim.${crypto.randomUUID()}` };
  const components = params.length
    ? [{ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p) })) }]
    : [];
  const r = await call(channel, `${channel.phone_number_id}/messages`, {
    messaging_product: 'whatsapp', to, type: 'template',
    template: { name, language: { code: language }, components },
  });
  return { id: r.messages?.[0]?.id };
}

// Mídia por link público (o arquivo precisa estar acessível pela Meta).
async function sendMedia(channel, to, kind, link, caption) {
  if (isSimulated(channel)) return { simulated: true, id: `sim.${crypto.randomUUID()}` };
  const payload = { link };
  if (caption && kind !== 'audio') payload.caption = caption;
  const r = await call(channel, `${channel.phone_number_id}/messages`, {
    messaging_product: 'whatsapp', to, type: kind, [kind]: payload,
  });
  return { id: r.messages?.[0]?.id };
}

async function markRead(channel, waMessageId) {
  if (isSimulated(channel) || !waMessageId) return;
  await call(channel, `${channel.phone_number_id}/messages`, {
    messaging_product: 'whatsapp', status: 'read', message_id: waMessageId,
  }).catch(() => {});
}

// Assinatura X-Hub-Signature-256 do webhook (requer WA_APP_SECRET).
function validSignature(rawBody, header) {
  if (!config.wa.appSecret) return true; // sem segredo configurado, não valida (apenas dev)
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', config.wa.appSecret).update(rawBody).digest('hex');
  const got = header.slice(7);
  return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

module.exports = { sendText, sendTemplate, sendMedia, markRead, validSignature, isSimulated };
