import { detectCountry } from './country.js';

const FIELD_ALIASES = {
  name: ['name', 'full_name', 'fullname', 'contact_name', 'contact', 'person', '姓名', '联系人'],
  company: ['company', 'company_name', 'companyName', 'org', 'organization', '公司', '单位'],
  title: ['title', 'position', 'role', 'job_title', 'jobTitle', '职位', '头衔', '职务'],
  phone: ['phone', 'phone_number', 'phoneNumber', 'tel', 'telephone', 'mobile', 'cell', '电话', '手机', '联系电话'],
  email: ['email', 'email_address', 'emailAddress', 'mail', 'e_mail', '邮箱', '电子邮箱'],
  wechat: ['wechat', 'wechat_id', 'wechatId', 'wx', '微信', '微信号'],
  whatsapp: ['whatsapp', 'wa', 'whatsapp_number', 'whats_app'],
  telegram_username: ['telegram_username', 'telegram', 'tg', 'tg_username'],
  website: ['website', 'web', 'url', 'site', 'domain', 'homepage', '网站', '网址'],
  address: ['address', 'addr', 'location', '地址', '公司地址'],
  country: ['country', 'region', 'nation', '国家'],
  needed_product: ['needed_product', 'needed_products', 'neededProduct', 'product', 'products', '需求产品'],
  contact_type: ['contact_type', 'contactType', 'type', 'category', 'customer_type', '联系人类型'],
  tags: ['tags', 'tag', 'labels', '标签'],
  notes: ['notes', 'note', 'remark', 'remarks', 'description', 'comment', '备注'],
  source: ['source', 'origin', '来源'],
  created_by: ['created_by', 'createdBy', 'owner', 'operator', '添加人'],
};

const SOCIAL_KEYS = ['social_media', 'socialMedia', 'social', 'linkedin', 'instagram', 'facebook', 'twitter', 'x', 'tiktok', 'youtube', '社交媒体'];

const MERGE_SCALAR_FIELDS = [
  'name',
  'company',
  'title',
  'phone',
  'email',
  'wechat',
  'whatsapp',
  'social_media',
  'telegram_username',
  'website',
  'address',
  'country',
  'contact_type',
];

function valueToString(val) {
  if (val === undefined || val === null) return '';
  if (Array.isArray(val)) {
    return val
      .map((item) => String(item ?? '').trim())
      .filter(Boolean)
      .join(', ');
  }
  if (typeof val === 'object') {
    return Object.entries(val)
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
      .map(([k, v]) => `${k}: ${String(v).trim()}`)
      .join(', ');
  }
  return String(val).trim();
}

function pickFirstAlias(raw, aliases) {
  for (const key of aliases) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      const str = valueToString(raw[key]);
      if (str) return str;
    }
  }
  return '';
}

function collectSocialMedia(raw) {
  const parts = [];
  const seen = new Set();
  for (const key of SOCIAL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const str = valueToString(raw[key]);
    if (!str) continue;
    const formatted =
      ['linkedin', 'instagram', 'facebook', 'twitter', 'x', 'tiktok', 'youtube'].includes(key) &&
      !/^https?:\/\//i.test(str) &&
      !str.includes(':')
        ? `${key}: ${str}`
        : str;
    for (const seg of formatted.split(',').map((s) => s.trim()).filter(Boolean)) {
      const norm = seg.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        parts.push(seg);
      }
    }
  }
  return parts.join(', ');
}

function mergeListStrings(a = '', b = '') {
  const merged = [];
  const seen = new Set();
  for (const src of [a, b]) {
    for (const item of String(src || '').split(/[,，、;；]+/)) {
      const clean = item.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        merged.push(clean);
      }
    }
  }
  return merged.join(', ');
}

export function normalizeWebhookContact(raw = {}, defaults = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const normalized = {};

  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    normalized[field] = pickFirstAlias(src, aliases);
  }
  normalized.social_media = collectSocialMedia(src);

  if (defaults.needed_product) {
    normalized.needed_product = mergeListStrings(defaults.needed_product, normalized.needed_product);
  }
  if (defaults.tags) {
    normalized.tags = mergeListStrings(defaults.tags, normalized.tags);
  }
  if (!normalized.contact_type && defaults.contact_type) {
    normalized.contact_type = String(defaults.contact_type).trim();
  }
  if (!normalized.source) {
    normalized.source = String(defaults.source || 'webhook').trim() || 'webhook';
  }
  if (!normalized.created_by) {
    normalized.created_by = String(defaults.created_by || 'Webhook').trim() || 'Webhook';
  }
  if (!normalized.country) {
    normalized.country = detectCountry(normalized);
  }

  return normalized;
}

function hasValidIdentifier(contact) {
  return Boolean(
    contact.name ||
      contact.company ||
      contact.phone ||
      contact.email ||
      contact.website ||
      contact.telegram_username ||
      contact.whatsapp ||
      contact.wechat
  );
}

function buildMergePatch(existing, incoming) {
  const patch = {};
  for (const field of MERGE_SCALAR_FIELDS) {
    if (!existing[field] && incoming[field]) {
      patch[field] = incoming[field];
    }
  }

  const mergedProducts = mergeListStrings(existing.needed_product, incoming.needed_product);
  if (mergedProducts && mergedProducts !== (existing.needed_product || '')) {
    patch.needed_product = mergedProducts;
  }

  const mergedTags = mergeListStrings(existing.tags, incoming.tags);
  if (mergedTags && mergedTags !== (existing.tags || '')) {
    patch.tags = mergedTags;
  }

  if (incoming.notes) {
    const existingNotes = (existing.notes || '').trim();
    if (!existingNotes) {
      patch.notes = incoming.notes;
    } else if (!existingNotes.includes(incoming.notes)) {
      patch.notes = `${existingNotes}\n${incoming.notes}`;
    }
  }

  return patch;
}

function extractRawItems(body) {
  if (Array.isArray(body)) {
    return { items: body, isBatch: true };
  }
  if (!body || typeof body !== 'object') {
    return { items: [], isBatch: false };
  }
  for (const listKey of ['contacts', 'customers', 'items', 'data']) {
    if (Array.isArray(body[listKey])) {
      return { items: body[listKey], isBatch: true };
    }
  }
  if (body.contact && typeof body.contact === 'object' && !Array.isArray(body.contact)) {
    return { items: [body.contact], isBatch: false };
  }
  return { items: [body], isBatch: false };
}

function resolveDuplicateStrategy(body = {}, query = {}) {
  const rawStrategy = String(
    query.duplicate_strategy ||
      query.on_duplicate ||
      body?.duplicate_strategy ||
      body?.on_duplicate ||
      ''
  )
    .trim()
    .toLowerCase();
  if (['merge', 'skip', 'create'].includes(rawStrategy)) {
    return rawStrategy;
  }
  if (body?.skipDuplicates === true || String(query.skipDuplicates) === 'true' || body?.upsert === false) {
    return 'skip';
  }
  return 'merge';
}

export function ingestWebhookContacts(store, body, { query = {} } = {}) {
  const { items: rawItems, isBatch } = extractRawItems(body);
  if (rawItems.length > 500) {
    throw new Error('单次 Webhook 最多支持推送 500 条联系人');
  }

  const rootObj = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const defaults = {
    needed_product: valueToString(query.needed_product || rootObj.default_needed_product || (isBatch ? rootObj.needed_product : '')),
    contact_type: valueToString(query.contact_type || rootObj.default_contact_type || (isBatch ? rootObj.contact_type : '')),
    tags: valueToString(query.tags || rootObj.default_tags || (isBatch ? rootObj.tags : '')),
    source: valueToString(query.source || rootObj.default_source || (isBatch ? rootObj.source : '') || 'webhook'),
    created_by: valueToString(query.created_by || rootObj.default_created_by || (isBatch ? rootObj.created_by : '') || 'Webhook'),
  };
  const strategy = resolveDuplicateStrategy(rootObj, query);

  const results = [];
  const errors = [];
  let createdCount = 0;
  let mergedCount = 0;
  let unchangedCount = 0;
  let skippedCount = 0;

  rawItems.forEach((rawItem, index) => {
    const contact = normalizeWebhookContact(rawItem, defaults);
    if (!hasValidIdentifier(contact)) {
      errors.push({ index, error: '缺少姓名、公司、电话、邮箱或网站等有效联系人字段' });
      return;
    }

    if (strategy !== 'create') {
      const duplicates = store.findPotentialDuplicates(contact);
      if (duplicates.length > 0) {
        const existing = duplicates[0];
        if (strategy === 'skip') {
          skippedCount += 1;
          results.push({ index, action: 'skipped', id: existing.id, customer: existing });
          return;
        }
        const patch = buildMergePatch(existing, contact);
        if (Object.keys(patch).length > 0) {
          const updated = store.updateCustomer(existing.id, patch);
          mergedCount += 1;
          results.push({ index, action: 'merged', id: updated.id, customer: updated });
        } else {
          unchangedCount += 1;
          results.push({ index, action: 'unchanged', id: existing.id, customer: existing });
        }
        return;
      }
    }

    const created = store.createCustomer(contact);
    createdCount += 1;
    results.push({ index, action: 'created', id: created.id, customer: created });
  });

  return {
    ok: errors.length === 0 || results.length > 0,
    total: rawItems.length,
    createdCount,
    mergedCount,
    unchangedCount,
    skippedCount,
    errorCount: errors.length,
    results,
    errors,
  };
}
