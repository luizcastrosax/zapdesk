// Webhook oficial da Meta + simulador de cliente para testes sem número real.
const express = require('express');
const config = require('../config');
const { db } = require('../db');
const { requireAuth, requirePerm } = require('../auth');
const wa = require('../whatsapp/cloudApi');
const svc = require('../services/conversations');
const { wrap, fail, normalizePhone } = require('./util');

const r = express.Router();

// Verificação inicial (a Meta chama com GET ao cadastrar o webhook).
r.get('/webhook/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.wa.verifyToken) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  res.sendStatus(403);
});

function extractBody(m) {
  switch (m.type) {
    case 'text': return m.text?.body;
    case 'button': return m.button?.text;
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title;
    case 'location': return `📍 ${m.location?.name || ''} https://maps.google.com/?q=${m.location?.latitude},${m.location?.longitude}`;
    case 'image': case 'video': case 'document': case 'audio': case 'sticker':
      return m[m.type]?.caption || m[m.type]?.filename || null;
    case 'contacts': return `Contato compartilhado: ${m.contacts?.[0]?.name?.formatted_name || ''}`;
    case 'reaction': return `Reagiu ${m.reaction?.emoji || ''}`;
    default: return `[${m.type}]`;
  }
}

// Recebimento. Responde 200 rápido e processa; a Meta reenvia se falhar.
r.post('/webhook/whatsapp', express.raw({ type: '*/*', limit: '5mb' }), async (req, res) => {
  const raw = req.body instanceof Buffer ? req.body : Buffer.from(JSON.stringify(req.body || {}));
  if (!wa.validSignature(raw, req.get('x-hub-signature-256'))) return res.sendStatus(401);
  res.sendStatus(200);
  let payload;
  try { payload = JSON.parse(raw.toString('utf8')); } catch { return; }

  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const phoneNumberId = v.metadata?.phone_number_id;
      const channel = db.prepare('SELECT * FROM channels WHERE phone_number_id = ? AND active = 1').get(phoneNumberId);
      if (!channel) { console.warn('[webhook] número não cadastrado:', phoneNumberId); continue; }
      const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name]));

      for (const m of v.messages || []) {
        try {
          const mediaId = m[m.type]?.id;
          await svc.handleInbound({
            channel, from: m.from, name: names[m.from], waMessageId: m.id, type: m.type,
            body: extractBody(m),
            // A mídia da Meta exige download autenticado; guardamos a referência.
            mediaUrl: mediaId ? `/api/media/${channel.id}/${mediaId}` : null,
            mime: m[m.type]?.mime_type || null,
          });
          wa.markRead(channel, m.id);
        } catch (e) { console.error('[webhook] erro ao processar mensagem', e); }
      }
      for (const s of v.statuses || []) {
        svc.updateMessageStatus(s.id, s.status, s.errors?.[0]?.title);
      }
    }
  }
});

// <img> não envia cabeçalho Authorization; aceita ?token= nesta rota.
function requireAuthQuery(req, res, next) {
  if (req.query.token && !req.headers.authorization) req.headers.authorization = 'Bearer ' + req.query.token;
  return requireAuth()(req, res, next);
}

// Proxy de mídia recebida (baixa da Meta com o token do canal).
r.get('/api/media/:channelId/:mediaId', requireAuthQuery, wrap(async (req, res) => {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(+req.params.channelId);
  if (!ch || wa.isSimulated(ch)) throw fail(404, 'mídia indisponível');
  const meta = await fetch(`https://graph.facebook.com/${config.wa.graphVersion}/${req.params.mediaId}`, {
    headers: { Authorization: `Bearer ${ch.access_token}` } }).then(x => x.json());
  if (!meta.url) throw fail(404, 'mídia expirada');
  const file = await fetch(meta.url, { headers: { Authorization: `Bearer ${ch.access_token}` } });
  res.setHeader('Content-Type', meta.mime_type || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(Buffer.from(await file.arrayBuffer()));
}));

// Simulador: injeta uma mensagem como se um cliente tivesse escrito.
r.post('/api/simulate/inbound', express.json(), requireAuth(), requirePerm('admin.configurar'), wrap(async (req, res) => {
  if (!config.simulatorEnabled) throw fail(403, 'simulador desativado');
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(+req.body.channelId || 1);
  if (!channel) throw fail(400, 'canal inválido');
  const from = normalizePhone(req.body.from);
  if (!from) throw fail(400, 'telefone inválido');
  const result = await svc.handleInbound({
    channel, from, name: req.body.name, waMessageId: `simin.${Date.now()}.${Math.random().toString(36).slice(2)}`,
    type: 'text', body: req.body.body || 'Olá!',
  });
  res.json(result || { ignored: true });
}));

module.exports = r;
