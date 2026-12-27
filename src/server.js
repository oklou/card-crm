import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from './db.js';
import { extractCustomerFromImage, parseBusinessCardText } from './ocr.js';
import { generateCustomersExcel } from './excel.js';
import { createZipBuffer } from './zip.js';
import { TelegramService } from './telegram.js';
import { importCustomersFromCsvText } from './csv.js';
import { ingestWebhookContacts } from './webhook.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const VISION_BIN = path.join(ROOT_DIR, 'bin', 'vision_ocr');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export function createApp({
  dataDir = path.join(ROOT_DIR, 'data'),
  uploadsDir = path.join(ROOT_DIR, 'uploads'),
  publicDir = PUBLIC_DIR,
  visionBin = VISION_BIN,
  seedDefaults = true,
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const store = initDatabase(path.join(dataDir, 'crm.db'));
  if (seedDefaults) {
    store.seedDefaultCategories();
  }

  // Auto-generate a persistent random Webhook token if none configured yet
  const initialDbSettings = store.getSettings();
  if (!initialDbSettings.webhook_token && !process.env.WEBHOOK_TOKEN) {
    store.saveSettings({
      webhook_token: crypto.randomBytes(24).toString('hex'),
      webhook_enabled: initialDbSettings.webhook_enabled ?? '1',
    });
  }

  function getEffectiveSettings() {
    const dbSettings = store.getSettings();
    return {
      telegram_bot_token: dbSettings.telegram_bot_token ?? process.env.TELEGRAM_BOT_TOKEN ?? '',
      telegram_default_chat_id: dbSettings.telegram_default_chat_id ?? process.env.TELEGRAM_DEFAULT_CHAT_ID ?? '',
      ai_provider: dbSettings.ai_provider ?? process.env.AI_PROVIDER ?? 'none',
      ai_api_key: dbSettings.ai_api_key ?? process.env.AI_API_KEY ?? '',
      ai_base_url: dbSettings.ai_base_url ?? process.env.AI_BASE_URL ?? '',
      ai_model: dbSettings.ai_model ?? process.env.AI_MODEL ?? '',
      webhook_enabled: dbSettings.webhook_enabled ?? process.env.WEBHOOK_ENABLED ?? '1',
      webhook_token: dbSettings.webhook_token ?? process.env.WEBHOOK_TOKEN ?? '',
    };
  }

  const telegramService = new TelegramService({
    store,
    uploadsDir,
    visionBinaryPath: visionBin,
    getSettings: getEffectiveSettings,
  });

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '') || '.jpg';
      cb(null, `card_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (!file.mimetype || file.mimetype.startsWith('image/')) {
        cb(null, true);
      } else {
        cb(new Error('仅支持上传图片文件'));
      }
    },
  });

  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use(express.static(publicDir));

  function parseCookies(cookieHeader = '') {
    const out = {};
    for (const part of String(cookieHeader).split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) out[k] = decodeURIComponent(v);
    }
    return out;
  }

  function getSessionToken(req) {
    const cookies = parseCookies(req.headers.cookie || '');
    if (cookies.cardcrm_session) return cookies.cardcrm_session;
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
    return '';
  }

  function requireAuth(req, res, next) {
    const token = getSessionToken(req);
    const user = store.getSessionUser(token);
    if (!user) {
      return res.status(401).json({ error: '请先登录' });
    }
    req.user = user;
    req.sessionToken = token;
    next();
  }

  function requireAdmin(req, res, next) {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: '仅管理员可执行此操作' });
    }
    next();
  }

  function extractWebhookToken(req) {
    const headerToken = req.headers['x-webhook-token'] || req.headers['x-api-key'];
    if (headerToken) return String(headerToken).trim();
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
    if (req.query?.token) return String(req.query.token).trim();
    return '';
  }

  function tokensMatch(a, b) {
    if (!a || !b) return false;
    const hashA = crypto.createHash('sha256').update(String(a)).digest();
    const hashB = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(hashA, hashB);
  }

  function requireWebhookAuth(req, res, next) {
    const s = getEffectiveSettings();
    if (s.webhook_enabled === '0') {
      return res.status(403).json({ error: 'Webhook 接口已禁用，请在管理后台设置中开启' });
    }
    if (!s.webhook_token) {
      return res.status(503).json({ error: 'Webhook Token 尚未配置' });
    }
    const provided = extractWebhookToken(req);
    if (!tokensMatch(provided, s.webhook_token)) {
      return res.status(401).json({ error: 'Webhook Token 无效' });
    }
    next();
  }

  // Auth endpoints
  app.post('/api/auth/login', (req, res) => {
    try {
      const { email, password } = req.body || {};
      const user = store.authenticateUser(email, password);
      if (!user) {
        return res.status(401).json({ error: '账号或密码错误' });
      }
      const token = store.createSession(user.id, 30);
      res.setHeader(
        'Set-Cookie',
        `cardcrm_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`
      );
      res.json({ user });
    } catch (err) {
      res.status(403).json({ error: err.message });
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = getSessionToken(req);
    if (token) store.deleteSession(token);
    res.setHeader('Set-Cookie', 'cardcrm_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const token = getSessionToken(req);
    const user = store.getSessionUser(token);
    if (!user) return res.status(401).json({ error: '未登录' });
    res.json({ user });
  });

  app.put('/api/auth/password', requireAuth, (req, res) => {
    try {
      const { oldPassword, newPassword } = req.body || {};
      store.changeOwnPassword(req.user.id, oldPassword, newPassword);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Protect uploaded business card images behind login
  app.use('/uploads', requireAuth, express.static(uploadsDir));

  // Admin: User / Account management
  app.get('/api/users', requireAuth, requireAdmin, (_req, res) => {
    res.json({ users: store.listUsers() });
  });

  app.post('/api/users', requireAuth, requireAdmin, (req, res) => {
    try {
      const user = store.createUser(req.body || {});
      res.status(201).json({ user, users: store.listUsers() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    try {
      const user = store.updateUser(req.params.id, req.body || {}, req.user.id);
      if (!user) return res.status(404).json({ error: '账号不存在' });
      res.json({ user, users: store.listUsers() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
    try {
      const ok = store.deleteUser(req.params.id, req.user.id);
      if (!ok) return res.status(404).json({ error: '账号不存在' });
      res.json({ ok: true, users: store.listUsers() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Real-time event stream for Telegram updates
  app.get('/api/events', requireAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    telegramService.addSSEClient(res);
  });

  // Stats & network info (for mobile browser QR / LAN link)
  app.get('/api/meta', requireAuth, (req, res) => {
    const port = req.socket.localPort || Number(process.env.PORT) || 3000;
    const interfaces = os.networkInterfaces();
    const lanUrls = [];
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          lanUrls.push(`http://${iface.address}:${port}`);
        }
      }
    }
    res.json({
      user: req.user,
      stats: store.getStats(),
      categories: store.listCategoryOptions(),
      facets: store.listFilterFacets(),
      telegram: telegramService.getStatus(),
      lanUrls,
      visionReady: process.platform === 'darwin' ? fs.existsSync(visionBin) : true,
    });
  });

  // Scan business card or photo -> OCR & extract fields (optionally autoSave)
  app.post('/api/scan', requireAuth, upload.single('image'), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: '请上传或拍摄名片/照片' });
      }
      const settings = getEffectiveSettings();
      const extracted = await extractCustomerFromImage({
        imagePath: req.file.path,
        visionBinaryPath: visionBin,
        settings,
      });
      const publicPath = `/uploads/${req.file.filename}`;
      const duplicates = store.findPotentialDuplicates(extracted);

      if (req.body?.autoSave === 'true' || req.body?.autoSave === true) {
        const created = store.createCustomer({
          ...extracted,
          image_path: publicPath,
          source: 'web',
          created_by: req.user.name || req.user.email,
        });
        return res.json({
          extracted: created,
          image_path: publicPath,
          duplicates,
          saved: true,
          ocr_engine: extracted.ocr_engine,
          ai_warning: extracted.ai_warning,
        });
      }

      res.json({
        extracted: {
          ...extracted,
          image_path: publicPath,
          source: 'web',
        },
        image_path: publicPath,
        duplicates,
        saved: false,
        ocr_engine: extracted.ocr_engine,
        ai_warning: extracted.ai_warning,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Parse pasted raw text (optional helper)
  app.post('/api/parse-text', requireAuth, (req, res) => {
    const text = req.body?.text || '';
    res.json({ extracted: parseBusinessCardText(text) });
  });

  // Categories CRUD (needed_product & contact_type)
  app.get('/api/categories', requireAuth, (_req, res) => {
    res.json(store.listCategoryOptions());
  });

  app.post('/api/categories', requireAuth, requireAdmin, (req, res) => {
    try {
      const { category, name } = req.body || {};
      const item = store.addCategoryOption(category, name);
      res.status(201).json({ item, categories: store.listCategoryOptions() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/categories/:id', requireAuth, requireAdmin, (req, res) => {
    try {
      const item = store.updateCategoryOption(req.params.id, req.body?.name);
      if (!item) return res.status(404).json({ error: '分类不存在' });
      res.json({ item, categories: store.listCategoryOptions() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/categories/:id', requireAuth, requireAdmin, (req, res) => {
    const ok = store.deleteCategoryOption(req.params.id);
    if (!ok) return res.status(404).json({ error: '分类不存在' });
    res.json({ ok: true, categories: store.listCategoryOptions() });
  });

  // Customers CRUD
  app.get('/api/customers', requireAuth, (req, res) => {
    const {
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
    } = req.query;
    const items = store.listCustomers({
      q,
      tag,
      needed_product,
      contact_type,
      country,
      company,
      website,
      created_by,
      created_date,
      limit,
      offset,
    });
    res.json({
      items,
      stats: store.getStats(),
      categories: store.listCategoryOptions(),
      facets: store.listFilterFacets(),
    });
  });

  app.get('/api/customers/:id', requireAuth, (req, res) => {
    const item = store.getCustomer(req.params.id);
    if (!item) return res.status(404).json({ error: '客户不存在' });
    const messages = store.listMessages({ customerId: item.id, limit: 100 });
    res.json({ item, messages });
  });

  app.post('/api/customers/import-csv', requireAuth, (req, res) => {
    try {
      const { csvText, needed_product = '', contact_type = '', skipDuplicates = true } = req.body || {};
      if (!csvText || !String(csvText).trim()) {
        return res.status(400).json({ error: '请先选择并读取 CSV 文件' });
      }
      const result = importCustomersFromCsvText(store, String(csvText), {
        neededProduct: String(needed_product || ''),
        contactType: String(contact_type || ''),
        skipDuplicates: Boolean(skipDuplicates),
        createdBy: req.user.name || req.user.email,
      });
      res.status(201).json({
        ok: true,
        total: result.total,
        insertedCount: result.inserted.length,
        skippedCount: result.skipped.length,
        skipped: result.skipped,
        stats: store.getStats(),
        categories: store.listCategoryOptions(),
        facets: store.listFilterFacets(),
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/customers', requireAuth, (req, res) => {
    try {
      const payload = { ...(req.body || {}) };
      if (!payload.created_by) payload.created_by = req.user.name || req.user.email;
      const created = store.createCustomer(payload);
      res.status(201).json({
        item: created,
        categories: store.listCategoryOptions(),
        facets: store.listFilterFacets(),
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/customers/:id', requireAuth, (req, res) => {
    const updated = store.updateCustomer(req.params.id, req.body);
    if (!updated) return res.status(404).json({ error: '客户不存在' });
    res.json({
      item: updated,
      categories: store.listCategoryOptions(),
      facets: store.listFilterFacets(),
    });
  });

  app.delete('/api/customers/:id', requireAuth, (req, res) => {
    const deleted = store.deleteCustomer(req.params.id);
    if (!deleted) return res.status(404).json({ error: '客户不存在' });
    res.json({ ok: true, facets: store.listFilterFacets() });
  });

  // Excel Export (.xlsx)
  app.get('/api/export/excel', requireAuth, async (req, res) => {
    try {
      const {
        q = '',
        tag = '',
        needed_product = '',
        contact_type = '',
        country = '',
        company = '',
        website = '',
        created_by = '',
        created_date = '',
      } = req.query;
      const customers = store.listCustomers({
        q,
        tag,
        needed_product,
        contact_type,
        country,
        company,
        website,
        created_by,
        created_date,
        limit: 10000,
      });
      const messages = store.listMessages({ limit: 10000 });
      const buffer = await generateCustomersExcel(customers, messages, { uploadsDir });
      const filename = `customers_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bundle Export: Excel (with embedded photos) + original photos folder (.zip)
  app.get('/api/export/bundle', requireAuth, async (req, res) => {
    try {
      const {
        q = '',
        tag = '',
        needed_product = '',
        contact_type = '',
        country = '',
        company = '',
        website = '',
        created_by = '',
        created_date = '',
      } = req.query;
      const customers = store.listCustomers({
        q,
        tag,
        needed_product,
        contact_type,
        country,
        company,
        website,
        created_by,
        created_date,
        limit: 10000,
      });
      const messages = store.listMessages({ limit: 10000 });
      const excelBuf = await generateCustomersExcel(customers, messages, { uploadsDir });
      const dateStr = new Date().toISOString().slice(0, 10);
      const entries = [{ name: `customers_${dateStr}.xlsx`, data: excelBuf }];

      const usedNames = new Set();
      for (const c of customers) {
        if (!c.image_path) continue;
        const base = path.basename(String(c.image_path));
        const full = path.join(uploadsDir, base);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;

        const ext = path.extname(base) || '.jpg';
        const label = [c.id, c.name, c.company]
          .filter(Boolean)
          .join('_')
          .replace(/[\\/:*?"<>|\s]+/g, '_')
          .replace(/_+/g, '_')
          .slice(0, 60);
        let photoName = `photos/${label || c.id}${ext}`;
        let counter = 2;
        while (usedNames.has(photoName)) {
          photoName = `photos/${label || c.id}_${counter++}${ext}`;
        }
        usedNames.add(photoName);
        entries.push({ name: photoName, data: fs.readFileSync(full) });
      }

      const zipBuf = createZipBuffer(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="customers_bundle_${dateStr}.zip"`);
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Telegram endpoints
  app.get('/api/telegram/status', requireAuth, (_req, res) => {
    res.json(telegramService.getStatus());
  });

  app.post('/api/telegram/start', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const status = await telegramService.start();
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: err.message, status: telegramService.getStatus() });
    }
  });

  app.post('/api/telegram/stop', requireAuth, requireAdmin, async (_req, res) => {
    await telegramService.stop();
    res.json(telegramService.getStatus());
  });

  app.get('/api/telegram/threads', requireAuth, (_req, res) => {
    res.json({ threads: store.listChatThreads() });
  });

  app.get('/api/telegram/messages', requireAuth, (req, res) => {
    const { customerId = null, chatId = null, limit = 100 } = req.query;
    res.json({ messages: store.listMessages({ customerId, chatId, limit }) });
  });

  app.post('/api/telegram/send', requireAuth, async (req, res) => {
    try {
      const { chatId, customerId, text } = req.body || {};
      if (!text || !String(text).trim()) {
        return res.status(400).json({ error: '消息内容不能为空' });
      }
      let targetChatId = chatId;
      if (!targetChatId && customerId) {
        const c = store.getCustomer(customerId);
        targetChatId = c?.telegram_chat_id;
      }
      if (!targetChatId) {
        targetChatId = getEffectiveSettings().telegram_default_chat_id;
      }
      if (!targetChatId) {
        return res.status(400).json({ error: '缺少目标 Chat ID（客户尚未绑定 Telegram Bot 对话，或未设置默认 Chat ID）' });
      }
      const result = await telegramService.sendMessage(targetChatId, String(text).trim(), {
        customerId: customerId || null,
        log: true,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/telegram/share-card', requireAuth, async (req, res) => {
    try {
      const { customerId, chatId } = req.body || {};
      const customer = store.getCustomer(customerId);
      if (!customer) return res.status(404).json({ error: '客户不存在' });
      const targetChatId = chatId || getEffectiveSettings().telegram_default_chat_id || customer.telegram_chat_id;
      if (!targetChatId) {
        return res.status(400).json({ error: '请填写目标 Chat ID 或在设置中配置默认接收 Chat ID' });
      }
      await telegramService.sendCustomerCard(targetChatId, customer);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Settings (Admin only)
  app.get('/api/settings', requireAuth, requireAdmin, (_req, res) => {
    const s = getEffectiveSettings();
    res.json({
      telegram_bot_token: s.telegram_bot_token ? maskSecret(s.telegram_bot_token) : '',
      telegram_bot_token_set: Boolean(s.telegram_bot_token),
      telegram_default_chat_id: s.telegram_default_chat_id,
      ai_provider: s.ai_provider,
      ai_api_key: s.ai_api_key ? maskSecret(s.ai_api_key) : '',
      ai_api_key_set: Boolean(s.ai_api_key),
      ai_base_url: s.ai_base_url,
      ai_model: s.ai_model,
      webhook_enabled: s.webhook_enabled !== '0' ? '1' : '0',
      webhook_token: s.webhook_token,
    });
  });

  app.put('/api/settings', requireAuth, requireAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const toSave = {};
      const allowed = [
        'telegram_bot_token',
        'telegram_default_chat_id',
        'ai_provider',
        'ai_api_key',
        'ai_base_url',
        'ai_model',
        'webhook_enabled',
        'webhook_token',
      ];
      for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(body, key)) {
          let val = String(body[key] ?? '').trim();
          if ((key === 'telegram_bot_token' || key === 'ai_api_key') && val.includes('••••')) {
            continue;
          }
          if (key === 'webhook_enabled') {
            val = val === '0' || val === 'false' ? '0' : '1';
          }
          toSave[key] = val;
        }
      }
      store.saveSettings(toSave);

      if (Object.prototype.hasOwnProperty.call(toSave, 'telegram_bot_token')) {
        if (toSave.telegram_bot_token) {
          try {
            await telegramService.start();
          } catch (err) {
            return res.json({
              ok: true,
              telegram: telegramService.getStatus(),
              warning: `设置已保存，但 Telegram 连接失败：${err.message}`,
            });
          }
        } else {
          await telegramService.stop();
        }
      }

      res.json({ ok: true, telegram: telegramService.getStatus() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Full database + uploads backup/restore (Admin only)
  app.get('/api/backup/export', requireAuth, requireAdmin, (_req, res) => {
    try {
      const backup = store.exportBackup();
      const files = [];
      if (fs.existsSync(uploadsDir)) {
        for (const name of fs.readdirSync(uploadsDir)) {
          const full = path.join(uploadsDir, name);
          if (fs.statSync(full).isFile()) {
            files.push({
              filename: name,
              base64: fs.readFileSync(full).toString('base64'),
            });
          }
        }
      }
      backup.uploads = files;
      const filename = `cardcrm_backup_${new Date().toISOString().slice(0, 10)}.json`;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(JSON.stringify(backup));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/backup/import', requireAuth, requireAdmin, async (req, res) => {
    try {
      const bundle = req.body;
      const summary = store.importBackup(bundle);

      fs.mkdirSync(uploadsDir, { recursive: true });
      for (const file of bundle.uploads || []) {
        if (!file?.filename || !file?.base64) continue;
        const safeName = path.basename(String(file.filename));
        if (!safeName) continue;
        fs.writeFileSync(path.join(uploadsDir, safeName), Buffer.from(file.base64, 'base64'));
      }

      if (getEffectiveSettings().telegram_bot_token) {
        try {
          await telegramService.start();
        } catch {
          // ignore transient telegram error during restore
        }
      } else {
        await telegramService.stop();
      }

      res.json({
        ok: true,
        summary,
        stats: store.getStats(),
        categories: store.listCategoryOptions(),
        facets: store.listFilterFacets(),
        telegram: telegramService.getStatus(),
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/webhook/rotate-token', requireAuth, requireAdmin, (_req, res) => {
    const nextToken = crypto.randomBytes(24).toString('hex');
    store.saveSettings({ webhook_token: nextToken });
    res.json({ ok: true, webhook_token: nextToken });
  });

  // External Webhook API (authenticated by Webhook Token)
  app.get('/api/webhook/ping', requireWebhookAuth, (_req, res) => {
    res.json({
      ok: true,
      service: 'card-crm-webhook',
      stats: store.getStats(),
    });
  });

  const handleWebhookPush = (req, res) => {
    try {
      const summary = ingestWebhookContacts(store, req.body, { query: req.query });
      if (summary.results.length === 0 && summary.errors.length > 0) {
        return res.status(400).json(summary);
      }
      res.status(summary.createdCount > 0 ? 201 : 200).json(summary);
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  };

  app.post('/api/webhook/contacts', requireWebhookAuth, handleWebhookPush);
  app.post('/api/webhook/customers', requireWebhookAuth, handleWebhookPush);

  // SPA fallback
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Not found' });
    }
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return { app, store, telegramService, getEffectiveSettings };
}

function maskSecret(str) {
  if (!str) return '';
  if (str.length <= 10) return '••••••';
  return `${str.slice(0, 5)}••••${str.slice(-4)}`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { app, telegramService, getEffectiveSettings } = createApp();
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '0.0.0.0';

  app.listen(PORT, HOST, async () => {
    console.log(`\n🚀 CardCRM 服务器已启动:`);
    console.log(`   本机访问: http://localhost:${PORT}`);
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name] || []) {
        if (iface.family === 'IPv4' && !iface.internal) {
          console.log(`   手机局域网访问: http://${iface.address}:${PORT}`);
        }
      }
    }

    if (getEffectiveSettings().telegram_bot_token) {
      try {
        await telegramService.start();
        console.log(`🤖 Telegram Bot 已连接: @${telegramService.botInfo?.username}`);
      } catch (err) {
        console.warn(`⚠️ Telegram Bot 启动失败: ${err.message}`);
      }
    } else {
      console.log(`ℹ️ Telegram Bot 尚未配置 Token，可在网页端「设置」中添加。`);
    }
  });
}
