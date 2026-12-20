import * as net from './net.ts';
import { settings } from './core.ts';
// ===================== WhatsApp Cloud API =====================
export const isSimulated = (ch: any) => !ch.access_token || !ch.phone_number_id || String(ch.phone_number_id).startsWith('SIMULADO');
async function graph(ch: any, body: unknown) {
  const res = await net.graphFetch(ch.access_token, `${ch.phone_number_id}/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
  return json;
}
const simId = () => ({ simulated: true, id: `sim.${crypto.randomUUID()}` });
export const wa = {
  async sendText(ch: any, to: string, text: string) {
    if (isSimulated(ch)) return simId();
    const r = await graph(ch, { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: true, body: text } });
    return { id: r.messages?.[0]?.id };
  },
  async sendTemplate(ch: any, to: string, name: string, language: string, params: unknown[] = []) {
    if (isSimulated(ch)) return simId();
    const components = params.length ? [{ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p) })) }] : [];
    const r = await graph(ch, { messaging_product: 'whatsapp', to, type: 'template', template: { name, language: { code: language }, components } });
    return { id: r.messages?.[0]?.id };
  },
  async sendMedia(ch: any, to: string, kind: string, link: string, caption?: string) {
    if (isSimulated(ch)) return simId();
    const payload: any = { link };
    if (caption && kind !== 'audio') payload.caption = caption;
    const r = await graph(ch, { messaging_product: 'whatsapp', to, type: kind, [kind]: payload });
    return { id: r.messages?.[0]?.id };
  },
  async markRead(ch: any, id: string) {
    if (isSimulated(ch) || !id) return;
    await graph(ch, { messaging_product: 'whatsapp', status: 'read', message_id: id }).catch(() => {});
  },
};
export async function validSignature(raw: Uint8Array, header: string | undefined) {
  const secret = (await settings()).wa_app_secret;
  if (!secret) return true;
  if (!header?.startsWith('sha256=')) return false;
  return (await net.hmacHex(new TextEncoder().encode(secret), raw)) === header.slice(7);
}

