// Configuração central. Tudo vem de variáveis de ambiente (arquivo .env opcional).
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

module.exports = {
  port: Number(process.env.PORT || 3000),
  jwtSecret: process.env.JWT_SECRET || 'troque-este-segredo-em-producao',
  dbFile: process.env.DB_FILE || path.join(__dirname, '..', 'data', 'zapdesk.db'),
  uploadDir: process.env.UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads'),
  // WhatsApp Cloud API (Meta)
  wa: {
    graphVersion: process.env.WA_GRAPH_VERSION || 'v21.0',
    verifyToken: process.env.WA_VERIFY_TOKEN || 'zapdesk-verify',
    appSecret: process.env.WA_APP_SECRET || '', // valida assinatura do webhook
  },
  // Sem token de canal configurado, o envio é simulado (útil para testar o painel)
  simulatorEnabled: process.env.SIMULATOR !== 'off',
  slaFirstResponseMin: Number(process.env.SLA_FIRST_RESPONSE_MIN || 5),
};
