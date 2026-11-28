import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function initDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT DEFAULT '',
      company TEXT DEFAULT '',
      title TEXT DEFAULT '',
      needed_product TEXT DEFAULT '',
      contact_type TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      wechat TEXT DEFAULT '',
      telegram_username TEXT DEFAULT '',
      telegram_chat_id TEXT DEFAULT '',
      website TEXT DEFAULT '',
      address TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      raw_ocr_text TEXT DEFAULT '',
      image_path TEXT DEFAULT '',
      source TEXT DEFAULT 'web',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS category_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL CHECK(category IN ('product', 'contact_type')),
      name TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      UNIQUE(category, name)
    );

    CREATE TABLE IF NOT EXISTS telegram_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      chat_id TEXT NOT NULL,
      username TEXT DEFAULT '',
      sender_name TEXT DEFAULT '',
      direction TEXT CHECK(direction IN ('in', 'out')) NOT NULL,
      message_type TEXT DEFAULT 'text',
      content TEXT DEFAULT '',
      media_path TEXT DEFAULT '',
      telegram_message_id INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_company ON customers(company);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_customers_tg_chat ON customers(telegram_chat_id);
    CREATE INDEX IF NOT EXISTS idx_messages_chat ON telegram_messages(chat_id);
    CREATE INDEX IF NOT EXISTS idx_messages_customer ON telegram_messages(customer_id);
  `);

  // Migrate older databases if columns are missing before creating indexes on them
  const cols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!cols.includes('needed_product')) {
    db.exec("ALTER TABLE customers ADD COLUMN needed_product TEXT DEFAULT ''");
  }
  if (!cols.includes('contact_type')) {
    db.exec("ALTER TABLE customers ADD COLUMN contact_type TEXT DEFAULT ''");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_customers_product ON customers(needed_product);
    CREATE INDEX IF NOT EXISTS idx_customers_contact_type ON customers(contact_type);
  `);

  return new CRMStore(db);
}

const CUSTOMER_FIELDS = [
  'name',
  'company',
  'title',
  'needed_product',
  'contact_type',
  'phone',
  'email',
  'wechat',
  'telegram_username',
  'telegram_chat_id',
  'website',
  'address',
  'tags',
  'notes',
  'raw_ocr_text',
  'image_path',
  'source',
];

function cleanTelegramUsername(val) {
  if (!val) return '';
  return String(val).trim().replace(/^@+/, '');
}

function parseMultiValues(val) {
  if (!val) return [];
  const seen = new Set();
  const out = [];
  for (const part of String(val).split(/[,，]/)) {
    const clean = part.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function normalizeMultiValues(val) {
  return parseMultiValues(val).join(', ');
}

export class CRMStore {
  constructor(db) {
    this.db = db;
  }

  close() {
    this.db.close();
  }

  ensureCategoryOption(category, name) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    if (category !== 'product' && category !== 'contact_type') {
      throw new Error('无效的分类类型');
    }
    this.db
      .prepare('INSERT OR IGNORE INTO category_options (category, name) VALUES (?, ?)')
      .run(category, clean);
    return this.db
      .prepare('SELECT * FROM category_options WHERE category = ? AND name = ?')
      .get(category, clean);
  }

  listCategoryOptions(category = null) {
    const prodCounts = new Map();
    for (const row of this.db
      .prepare("SELECT needed_product FROM customers WHERE needed_product != ''")
      .all()) {
      for (const item of parseMultiValues(row.needed_product)) {
        prodCounts.set(item, (prodCounts.get(item) || 0) + 1);
      }
    }
    const typeCounts = new Map(
      this.db
        .prepare("SELECT contact_type AS name, COUNT(*) AS cnt FROM customers WHERE contact_type != '' GROUP BY contact_type")
        .all()
        .map((r) => [r.name, r.cnt])
    );

    const enrich = (rows) =>
      rows.map((r) => ({
        ...r,
        count: (r.category === 'product' ? prodCounts.get(r.name) : typeCounts.get(r.name)) || 0,
      }));

    if (category) {
      const rows = this.db
        .prepare('SELECT * FROM category_options WHERE category = ? ORDER BY sort_order ASC, id ASC')
        .all(category);
      return enrich(rows);
    }

    const all = this.db
      .prepare('SELECT * FROM category_options ORDER BY sort_order ASC, id ASC')
      .all();
    return {
      product: enrich(all.filter((r) => r.category === 'product')),
      contact_type: enrich(all.filter((r) => r.category === 'contact_type')),
    };
  }

  addCategoryOption(category, name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('分类名称不能为空');
    return this.ensureCategoryOption(category, clean);
  }

  updateCategoryOption(id, newName) {
    const clean = String(newName || '').trim();
    if (!clean) throw new Error('分类名称不能为空');
    const existing = this.db.prepare('SELECT * FROM category_options WHERE id = ?').get(Number(id));
    if (!existing) return null;

    if (existing.name === clean) return existing;

    const col = existing.category === 'product' ? 'needed_product' : 'contact_type';
    const duplicate = this.db
      .prepare('SELECT * FROM category_options WHERE category = ? AND name = ? AND id != ?')
      .get(existing.category, clean, existing.id);

    const tx = this.db.transaction(() => {
      if (existing.category === 'product') {
        const rows = this.db
          .prepare("SELECT id, needed_product FROM customers WHERE needed_product != ''")
          .all();
        const updStmt = this.db.prepare(
          "UPDATE customers SET needed_product = ?, updated_at = datetime('now', 'localtime') WHERE id = ?"
        );
        for (const row of rows) {
          const items = parseMultiValues(row.needed_product);
          if (!items.includes(existing.name)) continue;
          const replaced = normalizeMultiValues(
            items.map((item) => (item === existing.name ? clean : item)).join(', ')
          );
          updStmt.run(replaced, row.id);
        }
      } else {
        this.db
          .prepare(`UPDATE customers SET ${col} = ?, updated_at = datetime('now', 'localtime') WHERE ${col} = ?`)
          .run(clean, existing.name);
      }
      if (duplicate) {
        this.db.prepare('DELETE FROM category_options WHERE id = ?').run(existing.id);
      } else {
        this.db.prepare('UPDATE category_options SET name = ? WHERE id = ?').run(clean, existing.id);
      }
    });
    tx();

    return this.db
      .prepare('SELECT * FROM category_options WHERE category = ? AND name = ?')
      .get(existing.category, clean);
  }

  deleteCategoryOption(id) {
    const existing = this.db.prepare('SELECT * FROM category_options WHERE id = ?').get(Number(id));
    if (!existing) return false;
    this.db.prepare('DELETE FROM category_options WHERE id = ?').run(Number(id));
    return true;
  }

  listCustomers({ q = '', tag = '', needed_product = '', contact_type = '', limit = 200, offset = 0 } = {}) {
    const where = [];
    const params = [];

    if (q && q.trim()) {
      const like = `%${q.trim()}%`;
      where.push(
        '(name LIKE ? OR company LIKE ? OR title LIKE ? OR needed_product LIKE ? OR contact_type LIKE ? OR phone LIKE ? OR email LIKE ? OR wechat LIKE ? OR telegram_username LIKE ? OR address LIKE ? OR tags LIKE ? OR notes LIKE ? OR raw_ocr_text LIKE ?)'
      );
      for (let i = 0; i < 13; i++) params.push(like);
    }

    if (tag && tag.trim()) {
      where.push('(tags LIKE ?)');
      params.push(`%${tag.trim()}%`);
    }

    if (needed_product && needed_product.trim()) {
      const needle = needed_product.trim();
      where.push("(',' || REPLACE(REPLACE(REPLACE(needed_product, '，', ','), ', ', ','), ' ,', ',') || ',') LIKE ?");
      params.push(`%,${needle},%`);
    }

    if (contact_type && contact_type.trim()) {
      where.push('(contact_type = ?)');
      params.push(contact_type.trim());
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `SELECT * FROM customers ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`;
    params.push(Number(limit), Number(offset));
    return this.db.prepare(sql).all(...params);
  }

  getCustomer(id) {
    return this.db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(id));
  }

  createCustomer(data = {}) {
    const clean = {};
    for (const field of CUSTOMER_FIELDS) {
      let val = data[field] ?? '';
      if (field === 'telegram_username') val = cleanTelegramUsername(val);
      if (field === 'needed_product') val = normalizeMultiValues(val);
      if (field === 'contact_type') val = String(val).trim();
      if (field === 'source' && !val) val = 'web';
      clean[field] = String(val);
    }

    for (const prod of parseMultiValues(clean.needed_product)) {
      this.ensureCategoryOption('product', prod);
    }
    if (clean.contact_type) this.ensureCategoryOption('contact_type', clean.contact_type);

    const cols = CUSTOMER_FIELDS.join(', ');
    const placeholders = CUSTOMER_FIELDS.map(() => '?').join(', ');
    const stmt = this.db.prepare(`INSERT INTO customers (${cols}) VALUES (${placeholders})`);
    const info = stmt.run(...CUSTOMER_FIELDS.map((f) => clean[f]));
    return this.getCustomer(info.lastInsertRowid);
  }

  updateCustomer(id, data = {}) {
    const existing = this.getCustomer(id);
    if (!existing) return null;

    const updates = [];
    const values = [];
    for (const field of CUSTOMER_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(data, field)) {
        let val = data[field] ?? '';
        if (field === 'telegram_username') val = cleanTelegramUsername(val);
        if (field === 'needed_product') val = normalizeMultiValues(val);
        if (field === 'contact_type') val = String(val).trim();
        updates.push(`${field} = ?`);
        values.push(String(val));
      }
    }
    if (!updates.length) return existing;

    if (data.needed_product) {
      for (const prod of parseMultiValues(data.needed_product)) {
        this.ensureCategoryOption('product', prod);
      }
    }
    if (data.contact_type && String(data.contact_type).trim()) {
      this.ensureCategoryOption('contact_type', String(data.contact_type).trim());
    }

    updates.push("updated_at = datetime('now', 'localtime')");
    values.push(Number(id));
    this.db.prepare(`UPDATE customers SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    return this.getCustomer(id);
  }

  deleteCustomer(id) {
    const existing = this.getCustomer(id);
    if (!existing) return false;
    this.db.prepare('DELETE FROM customers WHERE id = ?').run(Number(id));
    return existing;
  }

  findCustomerByTelegram(chatId, username = '') {
    if (chatId) {
      const byChat = this.db
        .prepare('SELECT * FROM customers WHERE telegram_chat_id = ? LIMIT 1')
        .get(String(chatId));
      if (byChat) return byChat;
    }
    const cleanUser = cleanTelegramUsername(username);
    if (cleanUser) {
      const byUser = this.db
        .prepare('SELECT * FROM customers WHERE LOWER(telegram_username) = LOWER(?) LIMIT 1')
        .get(cleanUser);
      if (byUser) return byUser;
    }
    return null;
  }

  findPotentialDuplicates({ phone = '', email = '', name = '' } = {}) {
    const conditions = [];
    const params = [];
    const cleanPhone = String(phone || '').replace(/[^\d]/g, '');
    if (cleanPhone.length >= 7) {
      conditions.push("REPLACE(REPLACE(REPLACE(phone, '-', ''), ' ', ''), '+', '') LIKE ?");
      params.push(`%${cleanPhone.slice(-8)}%`);
    }
    if (email && email.trim()) {
      conditions.push('LOWER(email) = LOWER(?)');
      params.push(email.trim());
    }
    if (!conditions.length && name && name.trim()) {
      conditions.push('LOWER(name) = LOWER(?)');
      params.push(name.trim());
    }
    if (!conditions.length) return [];
    return this.db
      .prepare(`SELECT * FROM customers WHERE ${conditions.join(' OR ')} LIMIT 5`)
      .all(...params);
  }

  logMessage({
    customer_id = null,
    chat_id,
    username = '',
    sender_name = '',
    direction = 'in',
    message_type = 'text',
    content = '',
    media_path = '',
    telegram_message_id = null,
  }) {
    const stmt = this.db.prepare(`
      INSERT INTO telegram_messages
      (customer_id, chat_id, username, sender_name, direction, message_type, content, media_path, telegram_message_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
      customer_id ? Number(customer_id) : null,
      String(chat_id),
      cleanTelegramUsername(username),
      String(sender_name || ''),
      direction,
      message_type,
      String(content || ''),
      String(media_path || ''),
      telegram_message_id ? Number(telegram_message_id) : null
    );
    return this.db.prepare('SELECT * FROM telegram_messages WHERE id = ?').get(info.lastInsertRowid);
  }

  listMessages({ customerId = null, chatId = null, limit = 100 } = {}) {
    if (customerId) {
      return this.db
        .prepare(
          `SELECT m.*, c.name AS customer_name, c.company AS customer_company
           FROM telegram_messages m
           LEFT JOIN customers c ON m.customer_id = c.id
           WHERE m.customer_id = ?
           ORDER BY m.id DESC LIMIT ?`
        )
        .all(Number(customerId), Number(limit))
        .reverse();
    }
    if (chatId) {
      return this.db
        .prepare(
          `SELECT m.*, c.name AS customer_name, c.company AS customer_company
           FROM telegram_messages m
           LEFT JOIN customers c ON m.customer_id = c.id
           WHERE m.chat_id = ?
           ORDER BY m.id DESC LIMIT ?`
        )
        .all(String(chatId), Number(limit))
        .reverse();
    }
    return this.db
      .prepare(
        `SELECT m.*, c.name AS customer_name, c.company AS customer_company
         FROM telegram_messages m
         LEFT JOIN customers c ON m.customer_id = c.id
         ORDER BY m.id DESC LIMIT ?`
      )
      .all(Number(limit))
      .reverse();
  }

  listChatThreads() {
    return this.db
      .prepare(`
        SELECT
          m.chat_id,
          MAX(m.username) AS username,
          MAX(m.sender_name) AS sender_name,
          MAX(m.customer_id) AS customer_id,
          MAX(c.name) AS customer_name,
          MAX(c.company) AS customer_company,
          MAX(m.created_at) AS last_at,
          (SELECT content FROM telegram_messages m2 WHERE m2.chat_id = m.chat_id ORDER BY m2.id DESC LIMIT 1) AS last_message,
          COUNT(*) AS message_count
        FROM telegram_messages m
        LEFT JOIN customers c ON m.customer_id = c.id
        GROUP BY m.chat_id
        ORDER BY MAX(m.id) DESC
      `)
      .all();
  }

  getStats() {
    const totalCustomers = this.db.prepare('SELECT COUNT(*) AS count FROM customers').get().count;
    const tgConnected = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM customers WHERE telegram_chat_id != '' OR telegram_username != ''"
      )
      .get().count;
    const totalMessages = this.db
      .prepare('SELECT COUNT(*) AS count FROM telegram_messages')
      .get().count;
    const recentToday = this.db
      .prepare("SELECT COUNT(*) AS count FROM customers WHERE date(created_at) = date('now', 'localtime')")
      .get().count;
    const tagRows = this.db
      .prepare("SELECT tags FROM customers WHERE tags != ''")
      .all();
    const tagSet = new Set();
    for (const row of tagRows) {
      for (const t of String(row.tags).split(/[,，]/)) {
        const clean = t.trim();
        if (clean) tagSet.add(clean);
      }
    }
    return {
      totalCustomers,
      tgConnected,
      totalMessages,
      recentToday,
      tags: Array.from(tagSet),
    };
  }

  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const out = {};
    for (const row of rows) {
      out[row.key] = row.value;
    }
    return out;
  }

  saveSettings(obj = {}) {
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const tx = this.db.transaction((entries) => {
      for (const [k, v] of entries) {
        upsert.run(k, String(v ?? ''));
      }
    });
    tx(Object.entries(obj));
    return this.getSettings();
  }
}
