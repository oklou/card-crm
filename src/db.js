import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { detectCountry, extractWebsiteDomain } from './country.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, origHash] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const origBuf = Buffer.from(origHash, 'hex');
  if (derived.length !== origBuf.length) return false;
  return crypto.timingSafeEqual(derived, origBuf);
}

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
      country TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      wechat TEXT DEFAULT '',
      whatsapp TEXT DEFAULT '',
      social_media TEXT DEFAULT '',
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

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'sales' CHECK(role IN ('admin', 'sales')),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_company ON customers(company);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_customers_tg_chat ON customers(telegram_chat_id);
    CREATE INDEX IF NOT EXISTS idx_messages_chat ON telegram_messages(chat_id);
    CREATE INDEX IF NOT EXISTS idx_messages_customer ON telegram_messages(customer_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);

  // Migrate older databases if columns are missing before creating indexes on them
  const cols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!cols.includes('needed_product')) {
    db.exec("ALTER TABLE customers ADD COLUMN needed_product TEXT DEFAULT ''");
  }
  if (!cols.includes('contact_type')) {
    db.exec("ALTER TABLE customers ADD COLUMN contact_type TEXT DEFAULT ''");
  }
  if (!cols.includes('created_by')) {
    db.exec("ALTER TABLE customers ADD COLUMN created_by TEXT DEFAULT ''");
  }
  if (!cols.includes('country')) {
    db.exec("ALTER TABLE customers ADD COLUMN country TEXT DEFAULT ''");
  }
  if (!cols.includes('whatsapp')) {
    db.exec("ALTER TABLE customers ADD COLUMN whatsapp TEXT DEFAULT ''");
  }
  if (!cols.includes('social_media')) {
    db.exec("ALTER TABLE customers ADD COLUMN social_media TEXT DEFAULT ''");
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_customers_product ON customers(needed_product);
    CREATE INDEX IF NOT EXISTS idx_customers_contact_type ON customers(contact_type);
    CREATE INDEX IF NOT EXISTS idx_customers_country ON customers(country);
  `);

  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount === 0) {
    db.prepare(
      'INSERT INTO users (email, name, role, password_hash, active) VALUES (?, ?, ?, ?, 1)'
    ).run('kanranhu@zep-tech.net', '管理员', 'admin', hashPassword('62790100'));
  }

  const store = new CRMStore(db);
  store.backfillMissingCountries();
  return store;
}

const CUSTOMER_FIELDS = [
  'name',
  'company',
  'title',
  'needed_product',
  'contact_type',
  'country',
  'phone',
  'email',
  'wechat',
  'whatsapp',
  'social_media',
  'telegram_username',
  'telegram_chat_id',
  'website',
  'address',
  'tags',
  'notes',
  'raw_ocr_text',
  'image_path',
  'source',
  'created_by',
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

export const DEFAULT_PRODUCT_CATEGORIES = [
  'IPS GAS',
  'IPS Water',
  'IPS FKM',
  'IPS 316L',
  'IPS 304',
  '316L',
  '304',
  'Carbon Steel',
  'Copper US',
  'Copper M EU',
  'Copper V EU',
  'Copper Nickel',
  'IPS Valve',
  'IPS Valve 316L',
  '316L Valve',
  'Carbon Steel Valve',
  'Brass Valve',
];

export class CRMStore {
  constructor(db) {
    this.db = db;
  }

  close() {
    this.db.close();
  }

  seedDefaultCategories() {
    const flag = this.db
      .prepare("SELECT value FROM settings WHERE key = 'seeded_default_products'")
      .get();
    if (flag?.value === '1') return;
    const tx = this.db.transaction(() => {
      for (const name of DEFAULT_PRODUCT_CATEGORIES) {
        this.ensureCategoryOption('product', name);
      }
      this.db
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('seeded_default_products', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
        )
        .run();
    });
    tx();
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

  listCustomers({
    q = '',
    tag = '',
    needed_product = '',
    contact_type = '',
    country = '',
    company = '',
    website = '',
    created_by = '',
    created_date = '',
    limit = 200,
    offset = 0,
  } = {}) {
    const where = [];
    const params = [];

    if (q && q.trim()) {
      const like = `%${q.trim()}%`;
      where.push(
        '(name LIKE ? OR company LIKE ? OR title LIKE ? OR needed_product LIKE ? OR contact_type LIKE ? OR country LIKE ? OR phone LIKE ? OR email LIKE ? OR wechat LIKE ? OR whatsapp LIKE ? OR social_media LIKE ? OR telegram_username LIKE ? OR website LIKE ? OR address LIKE ? OR tags LIKE ? OR notes LIKE ? OR raw_ocr_text LIKE ? OR created_by LIKE ? OR created_at LIKE ?)'
      );
      for (let i = 0; i < 19; i++) params.push(like);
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

    if (country && country.trim()) {
      where.push('(country = ?)');
      params.push(country.trim());
    }

    if (company && company.trim()) {
      where.push('(company = ?)');
      params.push(company.trim());
    }

    if (website && website.trim()) {
      const dom = extractWebsiteDomain(website.trim());
      where.push('(LOWER(website) = ? OR LOWER(website) LIKE ? OR LOWER(website) LIKE ? OR LOWER(website) LIKE ?)');
      params.push(dom, `%://${dom}%`, `%://www.${dom}%`, `www.${dom}%`);
    }

    if (created_by && created_by.trim()) {
      where.push('(created_by = ?)');
      params.push(created_by.trim());
    }

    if (created_date && created_date.trim()) {
      where.push('(substr(created_at, 1, 10) = ?)');
      params.push(created_date.trim());
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `SELECT * FROM customers ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`;
    params.push(Number(limit), Number(offset));
    return this.db.prepare(sql).all(...params);
  }

  listFilterFacets() {
    const countries = this.db
      .prepare(
        "SELECT country AS name, COUNT(*) AS count FROM customers WHERE country != '' GROUP BY country ORDER BY count DESC, name ASC"
      )
      .all();
    const companies = this.db
      .prepare(
        "SELECT company AS name, COUNT(*) AS count FROM customers WHERE company != '' GROUP BY company ORDER BY count DESC, name ASC"
      )
      .all();
    const creators = this.db
      .prepare(
        "SELECT created_by AS name, COUNT(*) AS count FROM customers WHERE created_by != '' GROUP BY created_by ORDER BY count DESC, name ASC"
      )
      .all();
    const dates = this.db
      .prepare(
        "SELECT substr(created_at, 1, 10) AS name, COUNT(*) AS count FROM customers WHERE created_at != '' GROUP BY substr(created_at, 1, 10) ORDER BY name DESC"
      )
      .all();

    const websiteCounts = new Map();
    for (const row of this.db.prepare("SELECT website FROM customers WHERE website != ''").all()) {
      const dom = extractWebsiteDomain(row.website);
      if (dom) {
        websiteCounts.set(dom, (websiteCounts.get(dom) || 0) + 1);
      }
    }
    const websites = Array.from(websiteCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    return { countries, companies, websites, creators, dates };
  }

  backfillMissingCountries() {
    const rows = this.db
      .prepare("SELECT id, phone, website, email, address, tags FROM customers WHERE country = '' OR country IS NULL")
      .all();
    if (!rows.length) return 0;
    const upd = this.db.prepare('UPDATE customers SET country = ? WHERE id = ?');
    let updatedCount = 0;
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        const detected = detectCountry(r);
        if (detected) {
          upd.run(detected, r.id);
          updatedCount++;
        }
      }
    });
    tx();
    return updatedCount;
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
      if (field === 'contact_type' || field === 'country') val = String(val).trim();
      if (field === 'source' && !val) val = 'web';
      clean[field] = String(val);
    }

    if (!clean.country) {
      clean.country = detectCountry(clean);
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

    const merged = { ...existing };
    const updates = [];
    const values = [];
    for (const field of CUSTOMER_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(data, field)) {
        let val = data[field] ?? '';
        if (field === 'telegram_username') val = cleanTelegramUsername(val);
        if (field === 'needed_product') val = normalizeMultiValues(val);
        if (field === 'contact_type' || field === 'country') val = String(val).trim();
        merged[field] = String(val);
        updates.push(`${field} = ?`);
        values.push(String(val));
      }
    }
    if (!updates.length) return existing;

    if (!merged.country) {
      const detected = detectCountry(merged);
      if (detected) {
        const idx = updates.indexOf('country = ?');
        if (idx >= 0) {
          values[idx] = detected;
        } else {
          updates.push('country = ?');
          values.push(detected);
        }
      }
    }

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

  appendCustomerNote(id, noteText) {
    const clean = String(noteText || '').trim();
    if (!clean) return this.getCustomer(id);
    const existing = this.getCustomer(id);
    if (!existing) return null;
    const prev = (existing.notes || '').trim();
    const combined = prev ? `${prev}\n${clean}` : clean;
    return this.updateCustomer(id, { notes: combined });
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

  sanitizeUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      active: Boolean(row.active),
      last_login_at: row.last_login_at || '',
      created_at: row.created_at || '',
      updated_at: row.updated_at || '',
    };
  }

  authenticateUser(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) return null;
    const row = this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
      .get(cleanEmail);
    if (!row) return null;
    if (!verifyPassword(password, row.password_hash)) return null;
    if (!row.active) {
      throw new Error('该账户已被停用，请联系管理员');
    }
    this.db
      .prepare("UPDATE users SET last_login_at = datetime('now', 'localtime') WHERE id = ?")
      .run(row.id);
    return this.sanitizeUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(row.id));
  }

  createSession(userId, ttlDays = 30) {
    const token = crypto.randomBytes(32).toString('hex');
    this.db
      .prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', 'localtime', ?))")
      .run(token, Number(userId), `+${Number(ttlDays)} days`);
    return token;
  }

  getSessionUser(token) {
    if (!token) return null;
    const row = this.db
      .prepare(`
        SELECT u.* FROM sessions s
        JOIN users u ON s.user_id = u.id
        WHERE s.token = ? AND s.expires_at > datetime('now', 'localtime') AND u.active = 1
        LIMIT 1
      `)
      .get(String(token));
    return this.sanitizeUser(row);
  }

  deleteSession(token) {
    if (!token) return;
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
  }

  listUsers() {
    const rows = this.db
      .prepare('SELECT * FROM users ORDER BY role ASC, id ASC')
      .all();
    return rows.map((r) => this.sanitizeUser(r));
  }

  getUser(id) {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
    return this.sanitizeUser(row);
  }

  createUser({ email, name = '', password, role = 'sales' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) throw new Error('登录账号/邮箱不能为空');
    if (!password || String(password).length < 6) {
      throw new Error('密码长度至少为 6 位');
    }
    const cleanRole = role === 'admin' ? 'admin' : 'sales';
    const existing = this.db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ?')
      .get(cleanEmail);
    if (existing) throw new Error('该登录账号已存在');

    const info = this.db
      .prepare('INSERT INTO users (email, name, role, password_hash, active) VALUES (?, ?, ?, ?, 1)')
      .run(cleanEmail, String(name || '').trim() || cleanEmail.split('@')[0], cleanRole, hashPassword(password));
    return this.getUser(info.lastInsertRowid);
  }

  updateUser(id, { email, name, role, active, password } = {}, actorUserId = null) {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
    if (!existing) return null;

    const updates = [];
    const values = [];

    if (email !== undefined) {
      const cleanEmail = String(email).trim().toLowerCase();
      if (!cleanEmail) throw new Error('登录账号不能为空');
      const dup = this.db
        .prepare('SELECT id FROM users WHERE LOWER(email) = ? AND id != ?')
        .get(cleanEmail, existing.id);
      if (dup) throw new Error('该登录账号已被占用');
      updates.push('email = ?');
      values.push(cleanEmail);
    }
    if (name !== undefined) {
      updates.push('name = ?');
      values.push(String(name).trim());
    }
    if (role !== undefined) {
      const cleanRole = role === 'admin' ? 'admin' : 'sales';
      if (existing.role === 'admin' && cleanRole !== 'admin') {
        const otherAdmins = this.db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND active = 1 AND id != ?")
          .get(existing.id).cnt;
        if (otherAdmins === 0) throw new Error('至少需要保留一位启用状态的管理员');
      }
      updates.push('role = ?');
      values.push(cleanRole);
    }
    if (active !== undefined) {
      const activeNum = active ? 1 : 0;
      if (actorUserId && Number(actorUserId) === existing.id && activeNum === 0) {
        throw new Error('不能停用当前登录的管理员账号');
      }
      if (existing.role === 'admin' && activeNum === 0) {
        const otherAdmins = this.db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND active = 1 AND id != ?")
          .get(existing.id).cnt;
        if (otherAdmins === 0) throw new Error('至少需要保留一位启用状态的管理员');
      }
      updates.push('active = ?');
      values.push(activeNum);
      if (activeNum === 0) {
        this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
      }
    }
    if (password !== undefined && String(password).length > 0) {
      if (String(password).length < 6) {
        throw new Error('新密码长度至少为 6 位');
      }
      updates.push('password_hash = ?');
      values.push(hashPassword(password));
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    }

    if (updates.length) {
      updates.push("updated_at = datetime('now', 'localtime')");
      values.push(existing.id);
      this.db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    }

    return this.getUser(existing.id);
  }

  deleteUser(id, actorUserId = null) {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
    if (!existing) return false;
    if (actorUserId && Number(actorUserId) === existing.id) {
      throw new Error('不能删除当前正在登录的账号');
    }
    if (existing.role === 'admin') {
      const otherAdmins = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND active = 1 AND id != ?")
        .get(existing.id).cnt;
      if (otherAdmins === 0) throw new Error('至少需要保留一位管理员账号');
    }
    this.db.prepare('DELETE FROM users WHERE id = ?').run(existing.id);
    return true;
  }

  changeOwnPassword(userId, oldPassword, newPassword) {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(Number(userId));
    if (!row) throw new Error('用户不存在');
    if (!verifyPassword(oldPassword, row.password_hash)) {
      throw new Error('原密码不正确');
    }
    if (!newPassword || String(newPassword).length < 6) {
      throw new Error('新密码长度至少为 6 位');
    }
    this.db
      .prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
      .run(hashPassword(newPassword), row.id);
    return true;
  }

  exportBackup() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      customers: this.db.prepare('SELECT * FROM customers ORDER BY id ASC').all(),
      category_options: this.db.prepare('SELECT * FROM category_options ORDER BY id ASC').all(),
      telegram_messages: this.db.prepare('SELECT * FROM telegram_messages ORDER BY id ASC').all(),
      settings: this.db.prepare('SELECT * FROM settings ORDER BY key ASC').all(),
      users: this.db.prepare('SELECT * FROM users ORDER BY id ASC').all(),
    };
  }

  importBackup(bundle) {
    if (!bundle || bundle.version !== 1 || !Array.isArray(bundle.customers)) {
      throw new Error('无效的备份文件格式');
    }

    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM telegram_messages').run();
      this.db.prepare('DELETE FROM customers').run();
      this.db.prepare('DELETE FROM category_options').run();
      this.db.prepare('DELETE FROM settings').run();

      const insertCat = this.db.prepare(
        'INSERT INTO category_options (id, category, name, sort_order, created_at) VALUES (?, ?, ?, ?, ?)'
      );
      for (const c of bundle.category_options || []) {
        insertCat.run(
          c.id ?? null,
          c.category,
          c.name,
          c.sort_order ?? 0,
          c.created_at || new Date().toISOString()
        );
      }

      const insertCust = this.db.prepare(`
        INSERT INTO customers (
          id, name, company, title, needed_product, contact_type, country,
          phone, email, wechat, whatsapp, social_media, telegram_username, telegram_chat_id,
          website, address, tags, notes, raw_ocr_text, image_path,
          source, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of bundle.customers || []) {
        const resolvedCountry = c.country || detectCountry(c);
        insertCust.run(
          c.id ?? null,
          c.name || '',
          c.company || '',
          c.title || '',
          c.needed_product || '',
          c.contact_type || '',
          resolvedCountry,
          c.phone || '',
          c.email || '',
          c.wechat || '',
          c.whatsapp || '',
          c.social_media || '',
          c.telegram_username || '',
          c.telegram_chat_id || '',
          c.website || '',
          c.address || '',
          c.tags || '',
          c.notes || '',
          c.raw_ocr_text || '',
          c.image_path || '',
          c.source || 'web',
          c.created_by || '',
          c.created_at || new Date().toISOString(),
          c.updated_at || new Date().toISOString()
        );
      }

      const insertMsg = this.db.prepare(`
        INSERT INTO telegram_messages (
          id, customer_id, chat_id, username, sender_name,
          direction, message_type, content, media_path, telegram_message_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of bundle.telegram_messages || []) {
        insertMsg.run(
          m.id ?? null,
          m.customer_id ?? null,
          String(m.chat_id),
          m.username || '',
          m.sender_name || '',
          m.direction || 'in',
          m.message_type || 'text',
          m.content || '',
          m.media_path || '',
          m.telegram_message_id ?? null,
          m.created_at || new Date().toISOString()
        );
      }

      const insertSetting = this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
      for (const s of bundle.settings || []) {
        insertSetting.run(s.key, String(s.value ?? ''));
      }

      const upsertUser = this.db.prepare(`
        INSERT INTO users (email, name, role, password_hash, active, last_login_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET
          name = excluded.name,
          role = excluded.role,
          password_hash = excluded.password_hash,
          active = excluded.active,
          updated_at = excluded.updated_at
      `);
      for (const u of bundle.users || []) {
        if (!u.email || !u.password_hash) continue;
        upsertUser.run(
          String(u.email).trim().toLowerCase(),
          u.name || '',
          u.role === 'admin' ? 'admin' : 'sales',
          u.password_hash,
          u.active ? 1 : 0,
          u.last_login_at || '',
          u.created_at || new Date().toISOString(),
          u.updated_at || new Date().toISOString()
        );
      }
    });

    tx();
    return {
      customers: (bundle.customers || []).length,
      categories: (bundle.category_options || []).length,
      messages: (bundle.telegram_messages || []).length,
    };
  }
}
