import * as net from './net.ts';
import postgres from 'npm:postgres@3.4.5';
import { isManager, key, userDepartments } from './core.ts';
// ===================== Banco =====================
const num = { to: 20, from: [20, 1700], parse: (x: string) => Number(x), serialize: (x: unknown) => String(x) };
export const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, {
  prepare: false, max: 4, idle_timeout: 20,
  connection: { search_path: 'zapdesk' },
  types: { bigint: num },
});

// Consulta com placeholders "?" (mesmo estilo do código original).
export async function all(text: string, ...args: unknown[]): Promise<any[]> {
  let i = 0;
  const t = text.replace(/\?/g, () => '$' + (++i));
  return await sql.unsafe(t, args.map(a => (a === undefined ? null : a)) as any[]);
}
export const get = async (text: string, ...args: unknown[]) => (await all(text, ...args))[0];

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
export const fail = (status: number, message: string) => new HttpError(status, message);

let settingsCache: Record<string, string> | null = null;
export async function settings() {
  if (!settingsCache) settingsCache = Object.fromEntries((await all('select key, value from settings')).map(r => [r.key, r.value]));
  return settingsCache;
}
export function resetSettings() { settingsCache = null; }

export async function audit(userId: number | null, action: string, entity?: string, entityId?: number | null, detail?: unknown) {
  await all('insert into audit_log (user_id, action, entity, entity_id, detail) values (?,?,?,?,?)',
    userId || null, action, entity || null, entityId || null, detail ? JSON.stringify(detail) : null);
}


// ===================== Tempo real (Supabase Realtime broadcast) =====================
// Cada sala vira um canal com nome derivado do segredo (HMAC): só recebe quem o servidor autoriza.
const topicCache = new Map<string, string>();
export async function topicFor(room: string) {
  if (topicCache.has(room)) return topicCache.get(room)!;
  const t = 'zd-' + (await net.hmacHex(await key(), new TextEncoder().encode('rt:' + room))).slice(0, 32);
  topicCache.set(room, t);
  return t;
}
const pending: Promise<unknown>[] = [];
export function emit(rooms: string[], event: string, payload: unknown) {
  const p = (async () => {
    const eid = crypto.randomUUID();
    const messages = await Promise.all([...new Set(rooms)].map(async r => ({ topic: await topicFor(r), event, payload: { ...(payload as object), _eid: eid } })));
    await net.broadcast(messages).catch(e => console.error('[realtime]', e));
  })();
  pending.push(p);
}
export async function flushEmits() { const list = pending.splice(0); await Promise.allSettled(list); }
export async function roomsFor(user: any) {
  const rooms = ['all', `user:${user.id}`, ...(await userDepartments(user.id)).map(d => `dep:${d}`)];
  if (isManager(user)) rooms.push('managers');
  return await Promise.all(rooms.map(topicFor));
}
export function emitConversation(conv: any, event = 'conversation:update', extra: Record<string, unknown> = {}) {
  if (!conv) return;
  const rooms = ['managers'];
  if (conv.department_id) rooms.push(`dep:${conv.department_id}`);
  if (conv.assignee_id) rooms.push(`user:${conv.assignee_id}`);
  emit(rooms, event, { conversation: conv, ...extra });
}


// ===================== Utilidades =====================
export function parseCsv(text: string) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ',';
  const split = (line: string) => {
    const out: string[] = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (ch === sep && !q) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(s => s.trim());
  };
  const header = split(lines[0]).map(h => h.toLowerCase());
  return lines.slice(1).map(l => Object.fromEntries(split(l).map((v, i) => [header[i], v]))) as Record<string, string>[];
}
export function toCsv(rows: any[], cols: string[]) {
  const esc = (v: unknown) => { const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + [cols.join(';'), ...rows.map(r => cols.map(c => esc(r[c])).join(';'))].join('\n');
}
export function normalizePhone(raw: unknown) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length <= 11) d = '55' + d;
  return d.length >= 12 && d.length <= 15 ? d : null;
}
export async function uploadMedia(file: File) {
  const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] || '').toLowerCase();
  try { return await net.storageUpload(`${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}${ext}`, file); }
  catch (e) { throw fail(500, (e as Error).message); }
}
