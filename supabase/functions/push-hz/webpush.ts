// Web Push sem bibliotecas: VAPID (RFC 8292) + criptografia aes128gcm (RFC 8291 / RFC 8188), só com WebCrypto.
// Funciona no Deno (Supabase Edge) e no Node 20+ (usado nos testes).

export type Inscricao = { endpoint: string; p256dh: string; auth: string };
export type ChaveVapid = { publica: string; privadaJwk: JsonWebKey; contato: string };

const enc = new TextEncoder();
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const deB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const junta = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}

// Cabeçalho Authorization: vapid t=<JWT ES256>, k=<chave pública>
export async function cabecalhoVapid(endpoint: string, v: ChaveVapid) {
  const aud = new URL(endpoint).origin;
  const cab = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const corpo = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: v.contato })));
  const chave = await crypto.subtle.importKey("jwk", { ...v.privadaJwk, key_ops: ["sign"], ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const ass = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, chave, enc.encode(`${cab}.${corpo}`)));
  return `vapid t=${cab}.${corpo}.${b64u(ass)}, k=${v.publica}`;
}

// Criptografa a mensagem para o aparelho (aes128gcm, um único registro).
export async function criptografar(insc: Inscricao, texto: string, sal?: Uint8Array, efemera?: CryptoKeyPair) {
  const uaPub = deB64u(insc.p256dh), segredo = deB64u(insc.auth);
  const par = efemera ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", par.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const comum = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, par.privateKey, 256));
  const ikm = await hkdf(segredo, comum, junta(enc.encode("WebPush: info\0"), uaPub, asPub), 32);
  const salt = sal ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const claro = junta(enc.encode(texto), new Uint8Array([2]));  // 0x02 = último registro, sem enchimento
  const cifra = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, claro));
  const rs = new Uint8Array([0, 0, 16, 0]);  // tamanho do registro: 4096
  return junta(salt, rs, new Uint8Array([asPub.length]), asPub, cifra);
}

// Envia. Devolve o status HTTP (404/410 = inscrição morta, pode apagar).
export async function enviar(insc: Inscricao, payload: unknown, v: ChaveVapid, ttl = 86400) {
  const corpo = await criptografar(insc, JSON.stringify(payload));
  const r = await fetch(insc.endpoint, {
    method: "POST",
    headers: { Authorization: await cabecalhoVapid(insc.endpoint, v), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(ttl), Urgency: "high" },
    body: corpo,
  });
  await r.arrayBuffer().catch(() => null);
  return r.status;
}

