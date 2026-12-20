// Utilitários das rotas: captura de erro assíncrono e CSV.
const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch((e) => {
  if (!e.status || e.status >= 500) console.error(e);
  if (res.headersSent) return;
  const msg = /UNIQUE constraint/.test(e.message) ? 'registro duplicado' : e.message || 'erro';
  res.status(e.status || 400).json({ error: msg });
});

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// CSV simples com suporte a aspas e separador ; ou ,
function parseCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const sep = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ',';
  const split = (line) => {
    const out = []; let cur = ''; let q = false;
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
  return lines.slice(1).map(l => Object.fromEntries(split(l).map((v, i) => [header[i], v])));
}

function toCsv(rows, cols) {
  const esc = (v) => { const s = v == null ? '' : String(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + [cols.join(';'), ...rows.map(r => cols.map(c => esc(r[c])).join(';'))].join('\n');
}

// Normaliza telefone brasileiro para o formato wa_id (só dígitos com DDI).
function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.length <= 11) d = '55' + d;
  return d.length >= 12 && d.length <= 15 ? d : null;
}

module.exports = { wrap, fail, parseCsv, toCsv, normalizePhone };
