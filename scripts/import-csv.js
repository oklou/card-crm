import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from '../src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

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
  // Check for explicit person name pattern like "帖中列 Gopinath Vilambil 为项目总监"
  const personMatch = String(evidence || '').match(/列\s*([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)+)\s*为/);
  if (personMatch) return personMatch[1].trim();
  const parts = String(handoff || '').split('·').map((s) => s.trim());
  return parts[1] || parts[0] || '';
}

export function mapLeadRecordToCustomer(rec, { neededProduct = 'IPS GAS', contactType = 'ZEP客户' } = {}) {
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

  const noteLines = [];
  const statusParts = [priority, bizType, market].filter(Boolean);
  if (statusParts.length) noteLines.push(`【跟进优先级/类型】${statusParts.join(' · ')}`);
  if (entry) noteLines.push(`【公开联络入口】${entry}`);
  if (evidence) noteLines.push(`【公开业务依据】${evidence}`);
  if (verify) noteLines.push(`【核实与去重】${verify}`);
  if (qZh) noteLines.push(`【建议首问】${qZh}`);
  if (qEn) noteLines.push(`【Suggested Question】${qEn}`);
  if (sources.length) noteLines.push(`【参考来源】${sources.join(' | ')}`);

  return {
    name: extractContactName(handoff, evidence),
    company,
    title: handoff,
    needed_product: neededProduct,
    contact_type: contactType,
    phone: phones.join(' / '),
    email: emails.join(', '),
    website: sources[0] || '',
    address: extractCityAddress(market, handoff),
    tags: [market, priority, bizType].filter(Boolean).join(', '),
    notes: noteLines.join('\n'),
    source: 'csv',
    created_by: 'CSV导入',
  };
}

export function importLeadsCsv({
  csvPath,
  dbPath = path.join(ROOT_DIR, 'data', 'crm.db'),
  neededProduct = 'IPS GAS',
  contactType = 'ZEP客户',
}) {
  const csvContent = fs.readFileSync(csvPath, 'utf8');
  const records = parseCSV(csvContent);
  const store = initDatabase(dbPath);
  const existingCompanies = new Set(
    store.listCustomers({ limit: 10000 }).map((c) => (c.company || '').trim().toLowerCase()).filter(Boolean)
  );

  const inserted = [];
  const skipped = [];
  try {
    for (const rec of records) {
      const data = mapLeadRecordToCustomer(rec, { neededProduct, contactType });
      const key = (data.company || '').trim().toLowerCase();
      if (key && existingCompanies.has(key)) {
        skipped.push(data.company);
        continue;
      }
      const created = store.createCustomer(data);
      if (key) existingCompanies.add(key);
      inserted.push(created);
    }
  } finally {
    store.close();
  }
  return { total: records.length, inserted, skipped };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const csvPath = process.argv[2];
  const neededProduct = process.argv[3] || 'IPS GAS';
  const contactType = process.argv[4] || 'ZEP客户';
  if (!csvPath) {
    console.error('Usage: node scripts/import-csv.js <csvPath> [neededProduct] [contactType]');
    process.exit(1);
  }
  const res = importLeadsCsv({ csvPath, neededProduct, contactType });
  console.log(
    JSON.stringify(
      {
        total: res.total,
        insertedCount: res.inserted.length,
        skippedCount: res.skipped.length,
        skipped: res.skipped,
        sample: res.inserted.slice(0, 3).map((c) => ({
          id: c.id,
          name: c.name,
          company: c.company,
          needed_product: c.needed_product,
          contact_type: c.contact_type,
          phone: c.phone,
          email: c.email,
        })),
      },
      null,
      2
    )
  );
}
