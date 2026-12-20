// Camada de dados. SQLite em modo WAL: simples para começar, com schema
// já pensado para migrar para Postgres sem mudar o modelo.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','supervisor','agent')),
  status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online','away','offline')),
  max_concurrent INTEGER NOT NULL DEFAULT 8,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#2f7d6d'
);

CREATE TABLE IF NOT EXISTS user_departments (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, department_id)
);

-- Cada número de WhatsApp é um canal. Vários canais = vários números.
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  display_phone TEXT NOT NULL,
  phone_number_id TEXT UNIQUE,          -- ID do número na Meta
  access_token TEXT,                    -- token do sistema (Meta)
  default_department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  greeting TEXT,                        -- mensagem automática de boas-vindas
  away_message TEXT,                    -- fora do horário
  business_hours TEXT,                  -- JSON {"1":["08:00","18:00"], ...} (0=domingo)
  auto_assign INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  wa_id TEXT NOT NULL UNIQUE,           -- telefone no formato internacional
  name TEXT,
  email TEXT,
  company TEXT,
  notes TEXT,
  blocked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','open','pending','resolved')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  unread INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  last_message_preview TEXT,
  last_inbound_at TEXT,                 -- controla a janela de 24h da Meta
  first_response_at TEXT,
  resolved_at TEXT,
  rating INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_conv_status ON conversations(status, last_message_at);
CREATE INDEX IF NOT EXISTS idx_conv_assignee ON conversations(assignee_id, status);
CREATE INDEX IF NOT EXISTS idx_conv_contact ON conversations(contact_id, channel_id, status);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in','out','note','system')),
  type TEXT NOT NULL DEFAULT 'text',
  body TEXT,
  media_url TEXT,
  media_mime TEXT,
  wa_message_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'sent',  -- pending|sent|delivered|read|failed|received
  error TEXT,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#8a6d3b'
);
CREATE TABLE IF NOT EXISTS conversation_tags (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, tag_id)
);

CREATE TABLE IF NOT EXISTS quick_replies (
  id INTEGER PRIMARY KEY,
  shortcut TEXT NOT NULL UNIQUE,        -- ex.: /pix
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY,
  channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                   -- nome aprovado na Meta
  language TEXT NOT NULL DEFAULT 'pt_BR',
  preview TEXT NOT NULL,                -- texto com {{1}}, {{2}}...
  params_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id INTEGER,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Etiquetas também no contato (para segmentar campanhas)
CREATE TABLE IF NOT EXISTS contact_tags (
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (contact_id, tag_id)
);

-- Permissões finas por usuário (além do papel)
CREATE TABLE IF NOT EXISTS user_permissions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (user_id, permission)
);

-- ===== CRM =====
CREATE TABLE IF NOT EXISTS pipelines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS stages (
  id INTEGER PRIMARY KEY,
  pipeline_id INTEGER NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  probability INTEGER NOT NULL DEFAULT 0,       -- % de chance de fechamento
  kind TEXT NOT NULL DEFAULT 'open' CHECK (kind IN ('open','won','lost'))
);
CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  pipeline_id INTEGER NOT NULL REFERENCES pipelines(id),
  stage_id INTEGER NOT NULL REFERENCES stages(id),
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  value_cents INTEGER NOT NULL DEFAULT 0,
  expected_close TEXT,
  lost_reason TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_deal_stage ON deals(pipeline_id, stage_id);
-- Linha do tempo da negociação: notas, mudanças de etapa, ligações...
CREATE TABLE IF NOT EXISTS deal_events (
  id INTEGER PRIMARY KEY,
  deal_id INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,                           -- note|stage|call|meeting|email|value|status
  body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Follow-ups: tarefas com data, ligadas a contato e/ou negociação
CREATE TABLE IF NOT EXISTS followups (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  due_at TEXT NOT NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id INTEGER REFERENCES deals(id) ON DELETE CASCADE,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  done INTEGER NOT NULL DEFAULT 0,
  notified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ===== Campanhas =====
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  channel_id INTEGER NOT NULL REFERENCES channels(id),
  template_id INTEGER REFERENCES templates(id),
  params TEXT,                                  -- JSON; aceita {nome} do contato
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','running','paused','done','canceled')),
  scheduled_at TEXT,
  rate_per_min INTEGER NOT NULL DEFAULT 30,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS campaign_recipients (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',       -- pending|sent|delivered|read|failed|skipped
  wa_message_id TEXT,
  error TEXT,
  sent_at TEXT,
  UNIQUE (campaign_id, contact_id)
);

-- ===== Agendamento de mensagens =====
CREATE TABLE IF NOT EXISTS scheduled_messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  body TEXT,
  template_id INTEGER REFERENCES templates(id),
  params TEXT,
  send_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',       -- pending|sent|failed|canceled
  error TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ===== Chat interno =====
CREATE TABLE IF NOT EXISTS team_messages (
  id INTEGER PRIMARY KEY,
  room TEXT NOT NULL,                           -- 'geral' | 'dm:<menor>:<maior>'
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  conversation_ref INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_team_room ON team_messages(room, id);
`);

// Permissões disponíveis (o admin tem todas por padrão).
const PERMISSIONS = [
  'inbox.ver_todos', 'inbox.transferir', 'contatos.editar', 'contatos.exportar',
  'crm.usar', 'crm.ver_todos', 'campanhas.gerenciar', 'relatorios.ver', 'admin.configurar',
];

// Semente inicial: só roda com o banco vazio.
function seed() {
  const has = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (has) return;
  const tx = db.transaction(() => {
    const dep = db.prepare('INSERT INTO departments (name, color) VALUES (?, ?)');
    const vendas = dep.run('Vendas', '#2f7d6d').lastInsertRowid;
    const suporte = dep.run('Suporte', '#3b5b9a').lastInsertRowid;
    dep.run('Financeiro', '#9a6b2f');

    const user = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?,?)');
    const hash = (p) => bcrypt.hashSync(p, 10);
    const admin = user.run('Administrador', 'admin@zapdesk.local', hash('admin123'), 'admin').lastInsertRowid;
    const ana = user.run('Ana (atendente)', 'ana@zapdesk.local', hash('ana123'), 'agent').lastInsertRowid;
    const ud = db.prepare('INSERT INTO user_departments VALUES (?, ?)');
    ud.run(admin, vendas); ud.run(admin, suporte); ud.run(ana, vendas); ud.run(ana, suporte);

    db.prepare(`INSERT INTO channels (name, display_phone, phone_number_id, default_department_id, greeting, away_message, business_hours)
                VALUES (?,?,?,?,?,?,?)`).run(
      'Canal principal', '+55 82 90000-0000', 'SIMULADO-1', vendas,
      'Olá! Recebemos sua mensagem. Em instantes um atendente vai falar com você.',
      'Nosso horário de atendimento é de segunda a sexta, das 8h às 18h. Responderemos assim que possível.',
      JSON.stringify({ 1: ['08:00', '18:00'], 2: ['08:00', '18:00'], 3: ['08:00', '18:00'], 4: ['08:00', '18:00'], 5: ['08:00', '18:00'], 6: ['08:00', '12:00'] })
    );

    const tag = db.prepare('INSERT INTO tags (name, color) VALUES (?, ?)');
    tag.run('Lead quente', '#b23b3b'); tag.run('Orçamento', '#8a6d3b'); tag.run('Pós-venda', '#3b5b9a');

    const qr = db.prepare('INSERT INTO quick_replies (shortcut, body) VALUES (?, ?)');
    qr.run('/ola', 'Olá! Tudo bem? Sou {atendente}, vou cuidar do seu atendimento.');
    qr.run('/pix', 'Segue nossa chave Pix para pagamento: (configure em Respostas rápidas).');
    qr.run('/fim', 'Posso ajudar em mais alguma coisa? Se não, vou encerrar o atendimento. Obrigado pelo contato!');

    const pid = db.prepare('INSERT INTO pipelines (name) VALUES (?)').run('Funil de vendas').lastInsertRowid;
    const st = db.prepare('INSERT INTO stages (pipeline_id, name, position, probability, kind) VALUES (?,?,?,?,?)');
    st.run(pid, 'Novo lead', 1, 10, 'open');
    st.run(pid, 'Qualificação', 2, 25, 'open');
    st.run(pid, 'Proposta enviada', 3, 50, 'open');
    st.run(pid, 'Negociação', 4, 75, 'open');
    st.run(pid, 'Ganho', 5, 100, 'won');
    st.run(pid, 'Perdido', 6, 0, 'lost');

    db.prepare(`INSERT INTO templates (channel_id, name, language, preview, params_count) VALUES (1, ?, 'pt_BR', ?, 1)`)
      .run('boas_vindas_promo', 'Olá {{1}}! Temos novidades especiais para você esta semana. Responda esta mensagem para saber mais.');

    const perm = db.prepare('INSERT INTO user_permissions VALUES (?, ?)');
    ['crm.usar', 'contatos.editar'].forEach(p => perm.run(ana, p));
  });
  tx();
}
seed();

function audit(userId, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
    .run(userId || null, action, entity || null, entityId || null, detail ? JSON.stringify(detail) : null);
}

// Data/hora em UTC no formato do SQLite, para comparar com datetime('now').
function nowSql(d = new Date()) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { db, audit, PERMISSIONS, nowSql };
