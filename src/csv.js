import { detectCountry } from './country.js';

export function parseCSV(text) {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (cleanText[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return [];

  const headers = rows[0].map((h) => h.trim());
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.every((c) => !String(c || '').trim())) continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = (r[j] ?? '').trim();
    }
    records.push(obj);
  }
  return records;
}

function uniqueMatches(text, regex) {
  const matches = text.match(regex) || [];
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const trimmed = m.trim();
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function extractCityAddress(market, handoff) {
  const parts = String(handoff || '').split('·').map((s) => s.trim());
  const loc = parts[0] || '';
  if (!loc || loc === market) return market;
  return market ? `${market} · ${loc}` : loc;
}

function extractContactName(handoff, evidence) {
  const personMatch = String(evidence || '').match(/列\s*([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)+)\s*为/);
  if (personMatch) return personMatch[1].trim();
  const parts = String(handoff || '').split('·').map((s) => s.trim());
  return parts[1] || parts[0] || '';
}

function isZepLeadsFormat(rec) {
  return (
    Object.prototype.hasOwnProperty.call(rec, '企业 / 跟进组') ||
    Object.prototype.hasOwnProperty.call(rec, '公开联络入口') ||
    Object.prototype.hasOwnProperty.call(rec, '建议转接')
  );
}

export function mapLeadRecordToCustomer(rec, { neededProduct = '', contactType = '', createdBy = 'CSV导入' } = {}) {
  if (!isZepLeadsFormat(rec)) {
    return mapGenericRecordToCustomer(rec, { neededProduct, contactType, createdBy });
  }

  const market = rec['市场'] || '';
  const priority = rec['跟进顺序'] || '';
  const bizType = rec['业务类型'] || '';
  const company = rec['企业 / 跟进组'] || '';
  const handoff = rec['建议转接'] || '';
  const evidence = rec['公开业务依据'] || '';
  const entry = rec['公开联络入口'] || '';
  const verify = rec['核实与去重'] || '';
  const qZh = rec['建议首问'] || '';
  const qEn = rec['Suggested question'] || '';
  const sources = [rec['来源一'], rec['来源二'], rec['来源三'], rec['来源四']].filter(Boolean);

  const combinedContactText = [entry, evidence, verify].join('\n');
  const emails = uniqueMatches(combinedContactText, /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  const phones = uniqueMatches(combinedContactText, /\+\d{1,3}(?:[\s-]?\d+){2,5}/g);
  let whatsapp = '';
  const waExplicit = combinedContactText.match(/(?:WhatsApp|WA)\s*[:：]?\s*(\+?\d[\d\s()-]{6,20}\d)/i);
  if (waExplicit) {
    whatsapp = waExplicit[1].trim();
  } else if (/WhatsApp/i.test(combinedContactText) && phones.length) {
    whatsapp = phones[0];
  }
  const socialLinks = sources.filter((u) =>
    /(?:linkedin\.com|instagram\.com|facebook\.com|fb\.com|twitter\.com|x\.com|youtube\.com|tiktok\.com)/i.test(u)
  );

  const noteLines = [];
  const statusParts = [priority, bizType, market].filter(Boolean);
  if (statusParts.length) noteLines.push(`【跟进优先级/类型】${statusParts.join(' · ')}`);
  if (entry) noteLines.push(`【公开联络入口】${entry}`);
  if (evidence) noteLines.push(`【公开业务依据】${evidence}`);
  if (verify) noteLines.push(`【核实与去重】${verify}`);
  if (qZh) noteLines.push(`【建议首问】${qZh}`);
  if (qEn) noteLines.push(`【Suggested Question】${qEn}`);
  if (sources.length) noteLines.push(`【参考来源】${sources.join(' | ')}`);

  const mapped = {
    name: extractContactName(handoff, evidence),
    company,
    title: handoff,
    needed_product: rec['需求产品'] || neededProduct || '',
    contact_type: rec['联系人类型'] || contactType || '',
    country: rec['国家'] || rec['country'] || rec['Country'] || '',
    phone: phones.join(' / '),
    email: emails.join(', '),
    whatsapp,
    social_media: socialLinks.join(', '),
    website: sources[0] || '',
    address: extractCityAddress(market, handoff),
    tags: [market, priority, bizType].filter(Boolean).join(', '),
    notes: noteLines.join('\n'),
    source: 'csv',
    created_by: createdBy,
  };
  if (!mapped.country) mapped.country = detectCountry(mapped);
  return mapped;
}

function firstNonEmpty(rec, keys) {
  for (const k of keys) {
    if (rec[k] && String(rec[k]).trim()) return String(rec[k]).trim();
  }
  return '';
}

export function mapGenericRecordToCustomer(rec, { neededProduct = '', contactType = '', createdBy = 'CSV导入' } = {}) {
  const mapped = {
    name: firstNonEmpty(rec, ['姓名', '联系人', 'name', 'Name', 'Contact']),
    company: firstNonEmpty(rec, ['公司', '企业', '单位', 'company', 'Company', 'Organization']),
    title: firstNonEmpty(rec, ['职位', '职务', '头衔', 'title', 'Title', 'Position']),
    needed_product: firstNonEmpty(rec, ['需求产品', '产品', '产品归类', 'needed_product', 'Product']) || neededProduct || '',
    contact_type: firstNonEmpty(rec, ['联系人类型', '客户类型', 'contact_type', 'Contact Type']) || contactType || '',
    country: firstNonEmpty(rec, ['国家', 'country', 'Country']),
    phone: firstNonEmpty(rec, ['电话', '手机', '联系方式', 'phone', 'Phone', 'Mobile', 'Tel']),
    email: firstNonEmpty(rec, ['邮箱', '电子邮件', 'email', 'Email', 'E-mail']),
    wechat: firstNonEmpty(rec, ['微信', '微信号', 'wechat', 'WeChat']),
    whatsapp: firstNonEmpty(rec, ['WhatsApp', 'whatsapp', 'WA', 'wa']),
    social_media: firstNonEmpty(rec, [
      '其他社交媒体',
      '社交媒体',
      '社交账号',
      'social_media',
      'Social Media',
      'LinkedIn',
      'Instagram',
      'Facebook',
    ]),
    telegram_username: firstNonEmpty(rec, ['Telegram 用户名', 'Telegram', 'TG', 'telegram_username']),
    website: firstNonEmpty(rec, ['网站', '官网', '网址', 'website', 'Website', 'URL']),
    address: firstNonEmpty(rec, ['地址', '地区', 'address', 'Address', 'Location']),
    tags: firstNonEmpty(rec, ['标签', 'tags', 'Tags']),
    notes: firstNonEmpty(rec, ['备注', '说明', 'notes', 'Notes']),
    source: 'csv',
    created_by: createdBy,
  };
  if (!mapped.country) mapped.country = detectCountry(mapped);
  return mapped;
}

export function importCustomersFromCsvText(
  store,
  csvText,
  { neededProduct = '', contactType = '', skipDuplicates = true, createdBy = 'CSV导入' } = {}
) {
  const records = parseCSV(csvText);
  if (!records.length) {
    throw new Error('CSV 文件为空或没有有效数据行');
  }

  const existingList = store.listCustomers({ limit: 10000 });
  const existingCompanies = new Set(
    existingList.map((c) => (c.company || '').trim().toLowerCase()).filter(Boolean)
  );
  const existingContacts = new Set(
    existingList
      .map((c) => (c.email || c.phone || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const inserted = [];
  const skipped = [];

  const tx = store.db.transaction(() => {
    for (const rec of records) {
      const data = mapLeadRecordToCustomer(rec, { neededProduct, contactType, createdBy });
      if (!data.name && !data.company && !data.phone && !data.email) {
        continue;
      }

      const compKey = (data.company || '').trim().toLowerCase();
      const contactKey = (data.email || data.phone || '').trim().toLowerCase();

      if (skipDuplicates) {
        if (compKey && existingCompanies.has(compKey)) {
          skipped.push(data.company);
          continue;
        }
        if (!compKey && contactKey && existingContacts.has(contactKey)) {
          skipped.push(data.name || contactKey);
          continue;
        }
      }

      const created = store.createCustomer(data);
      if (compKey) existingCompanies.add(compKey);
      if (contactKey) existingContacts.add(contactKey);
      inserted.push(created);
    }
  });

  tx();

  return {
    total: records.length,
    inserted,
    skipped,
  };
}
