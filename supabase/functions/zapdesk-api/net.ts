// Chamadas HTTP autenticadas (Supabase e Meta) concentradas num só lugar.
export const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
export const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
export const GRAPH = 'v21.0';
const bearer = (t: string) => 'Bearer ' + t;

export async function broadcast(messages: unknown[]) {
  await fetch(`${SUPABASE_URL}/realtime/v1/api/broadcast`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: bearer(SERVICE_KEY), 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
}
export async function storageUpload(path: string, file: File) {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/zapdesk-media/${path}`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: bearer(SERVICE_KEY), 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) throw new Error('falha ao salvar o arquivo');
  return `${SUPABASE_URL}/storage/v1/object/public/zapdesk-media/${path}`;
}
// Armazenamento fechado: quem está fora (WhatsApp) recebe um link assinado que vale 24h.
export async function signMedia(url: string) {
  const pub = `${SUPABASE_URL}/storage/v1/object/public/zapdesk-media/`;
  if (!url || !url.startsWith(pub)) return url;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/zapdesk-media/${url.slice(pub.length)}`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: bearer(SERVICE_KEY), 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn: 86400 }),
  });
  const j = await res.json().catch(() => ({}));
  return j.signedURL ? `${SUPABASE_URL}/storage/v1${j.signedURL}` : url;
}
export function graphFetch(accessToken: string, url: string, init: RequestInit = {}) {
  return fetch(url.startsWith('http') ? url : `https://graph.facebook.com/${GRAPH}/${url}`, {
    ...init, headers: { ...(init.headers || {}), Authorization: bearer(accessToken) },
  });
}
export async function hmacHex(secret: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, data))].map(b => b.toString(16).padStart(2, '0')).join('');
}

