import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import { initDatabase } from '../src/db.js';
import { parseBusinessCardText, extractCustomerFromImage, enhanceWithAI } from '../src/ocr.js';
import { generateCustomersExcel } from '../src/excel.js';
import { TelegramService } from '../src/telegram.js';
import { parseCSV, mapLeadRecordToCustomer } from '../src/csv.js';
import { detectCountry, extractWebsiteDomain } from '../src/country.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const VISION_BIN = path.join(ROOT_DIR, 'bin', 'vision_ocr');

test('parseBusinessCardText extracts Chinese and English business card fields', () => {
  const sample = `
    上海星河智能科技有限公司
    张伟
    联合创始人 & CTO
    手机: +86 138-0013-8000
    邮箱: wei.zhang@xinghe-ai.com
    微信: zhangwei_ai
    WhatsApp: +86 138 0013 8000
    LinkedIn: https://www.linkedin.com/in/weizhang
    Telegram: @wei_zhang_tg
    网站: https://www.xinghe-ai.com
    地址: 上海市浦东新区张江高科技园区科苑路88号
  `;
  const parsed = parseBusinessCardText(sample);
  assert.equal(parsed.name, '张伟');
  assert.match(parsed.company, /上海星河智能科技有限公司/);
  assert.match(parsed.title, /CTO/);
  assert.match(parsed.phone, /138-0013-8000/);
  assert.equal(parsed.email, 'wei.zhang@xinghe-ai.com');
  assert.equal(parsed.wechat, 'zhangwei_ai');
  assert.equal(parsed.whatsapp, '+86 138 0013 8000');
  assert.match(parsed.social_media, /linkedin\.com\/in\/weizhang/);
  assert.equal(parsed.telegram_username, 'wei_zhang_tg');
  assert.equal(parsed.website, 'https://www.xinghe-ai.com');
  assert.match(parsed.address, /浦东新区/);
});

test('CRMStore CRUD, duplicate check, and Telegram messages work', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-test-'));
  const store = initDatabase(path.join(tmpDir, 'test.db'));

  const c1 = store.createCustomer({
    name: 'Alice Chen',
    company: 'Acme Cloud Ltd.',
    title: 'VP of Sales',
    needed_product: 'IPS GAS, IPS 316L',
    contact_type: '潜在客户',
    phone: '+1 415 555 0199',
    email: 'alice@acme.io',
    telegram_username: '@alice_chen',
    tags: 'VIP,出海',
  });
  assert.ok(c1.id > 0);
  assert.equal(c1.telegram_username, 'alice_chen');
  assert.equal(c1.needed_product, 'IPS GAS, IPS 316L');
  assert.equal(c1.contact_type, '潜在客户');

  // Manually entered multi-select products & contact_type automatically appear in dropdown options
  const cats = store.listCategoryOptions();
  assert.equal(cats.product.length, 2);
  assert.equal(cats.product[0].name, 'IPS GAS');
  assert.equal(cats.product[1].name, 'IPS 316L');
  assert.equal(cats.contact_type.length, 1);
  assert.equal(cats.contact_type[0].name, '潜在客户');

  // Filtering by one product matches multi-select customers without substring false positives
  store.createCustomer({ name: 'Bob', needed_product: '316L' });
  assert.equal(store.listCustomers({ needed_product: 'IPS 316L' }).length, 1);
  assert.equal(store.listCustomers({ needed_product: '316L' }).length, 1);

  // Admin can rename category option and it cascades cleanly inside multi-select strings
  store.updateCategoryOption(cats.product[0].id, 'IPS GAS PRO');
  const reloadedC1 = store.getCustomer(c1.id);
  assert.equal(reloadedC1.needed_product, 'IPS GAS PRO, IPS 316L');

  // Admin can add and delete category options
  const addedType = store.addCategoryOption('contact_type', '代理商');
  assert.equal(addedType.name, '代理商');
  assert.equal(store.listCategoryOptions('contact_type').length, 2);
  store.deleteCategoryOption(addedType.id);
  assert.equal(store.listCategoryOptions('contact_type').length, 1);

  const dups = store.findPotentialDuplicates({ phone: '415-555-0199' });
  assert.equal(dups.length, 1);
  assert.equal(dups[0].id, c1.id);

  const updated = store.updateCustomer(c1.id, { telegram_chat_id: '987654321' });
  assert.equal(updated.telegram_chat_id, '987654321');

  const foundByTg = store.findCustomerByTelegram('987654321');
  assert.equal(foundByTg.id, c1.id);

  store.logMessage({
    customer_id: c1.id,
    chat_id: '987654321',
    username: 'alice_chen',
    sender_name: 'Alice',
    direction: 'in',
    content: 'Hi, nice meeting you!',
  });
  store.logMessage({
    customer_id: c1.id,
    chat_id: '987654321',
    username: 'alice_chen',
    sender_name: 'Bot',
    direction: 'out',
    content: 'Hello Alice!',
  });

  const threads = store.listChatThreads();
  assert.equal(threads.length, 1);
  assert.equal(threads[0].message_count, 2);

  const msgs = store.listMessages({ customerId: c1.id });
  assert.equal(msgs.length, 2);

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('initDatabase migrates legacy customers table without needed_product or contact_type', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-legacy-'));
  const dbFile = path.join(tmpDir, 'legacy.db');
  // Create legacy table directly via initDatabase's dependency better-sqlite3
  execFileSync(
    'node',
    [
      '--input-type=module',
      '-e',
      `import Database from 'better-sqlite3';
     const db = new Database(${JSON.stringify(dbFile)});
     db.exec("CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT DEFAULT '', company TEXT DEFAULT '', title TEXT DEFAULT '', phone TEXT DEFAULT '', email TEXT DEFAULT '', wechat TEXT DEFAULT '', telegram_username TEXT DEFAULT '', telegram_chat_id TEXT DEFAULT '', website TEXT DEFAULT '', address TEXT DEFAULT '', tags TEXT DEFAULT '', notes TEXT DEFAULT '', raw_ocr_text TEXT DEFAULT '', image_path TEXT DEFAULT '', source TEXT DEFAULT 'web', created_at TEXT, updated_at TEXT)");
     db.prepare("INSERT INTO customers (name, company) VALUES ('Old User', 'Old Co')").run();
     db.close();`,
    ],
    { cwd: ROOT_DIR }
  );
  const store = initDatabase(dbFile);
  const rows = store.listCustomers();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Old User');
  assert.equal(rows[0].needed_product, '');
  assert.equal(rows[0].contact_type, '');
  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('generateCustomersExcel builds valid xlsx workbook with Customers and Messages sheets', async () => {
  const customers = [
    {
      id: 1,
      name: '李明',
      company: '未来科技有限公司',
      title: '产品总监',
      needed_product: '工业传感器',
      contact_type: '渠道伙伴',
      phone: '13912345678',
      email: 'liming@future.cn',
      wechat: 'liming88',
      whatsapp: '+86 13912345678',
      social_media: 'https://www.linkedin.com/in/liming',
      telegram_username: 'liming_tg',
      telegram_chat_id: '112233',
      website: 'https://future.cn',
      address: '北京市海淀区中关村大街1号',
      tags: '重点客户',
      notes: '意向合作',
      source: 'web',
      image_path: '/uploads/demo.png',
      country: '中国',
      created_at: '2026-11-27 22:00:00',
      updated_at: '2026-11-27 22:00:00',
    },
  ];
  const messages = [
    {
      id: 1,
      customer_name: '李明',
      customer_company: '未来科技有限公司',
      direction: 'in',
      chat_id: '112233',
      username: 'liming_tg',
      sender_name: 'Li Ming',
      message_type: 'text',
      content: '请发一下报价单',
      created_at: '2026-11-27 22:05:00',
    },
  ];

  // Create a real 1x1 PNG in temp uploadsDir to verify embedded photo in Excel
  const tmpUploads = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-xlsx-img-'));
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  fs.writeFileSync(path.join(tmpUploads, 'demo.png'), tinyPng);

  const buffer = await generateCustomersExcel(customers, messages, { uploadsDir: tmpUploads });
  assert.ok(Buffer.isBuffer(buffer));
  assert.ok(buffer.length > 1000);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  assert.equal(wb.worksheets.length, 2);
  assert.ok(wb.model.media.length >= 1, 'Excel workbook should embed customer card image');
  const custSheet = wb.getWorksheet('客户信息 (Customers)');
  assert.equal(custSheet.getCell('B2').value, '李明');
  assert.equal(custSheet.getCell('E2').value, '工业传感器');
  assert.equal(custSheet.getCell('F2').value, '渠道伙伴');
  assert.equal(custSheet.getCell('J2').value, '@liming_tg');
  assert.equal(custSheet.getCell('U2').value, '中国');
  assert.equal(custSheet.getCell('V2').value, '+86 13912345678');
  assert.equal(custSheet.getCell('W2').value, 'https://www.linkedin.com/in/liming');
  fs.rmSync(tmpUploads, { recursive: true, force: true });
});

test('macOS Vision OCR recognizes rendered business card image end-to-end', async () => {
  assert.ok(fs.existsSync(VISION_BIN), 'vision_ocr binary should exist');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-ocr-'));
  const imgPath = path.join(tmpDir, 'card.png');
  const swiftGen = path.join(tmpDir, 'gen.swift');

  fs.writeFileSync(
    swiftGen,
    `
import AppKit
let size = NSSize(width: 900, height: 520)
let image = NSImage(size: size)
image.lockFocus()
NSColor.white.setFill()
NSRect(origin: .zero, size: size).fill()
let text = """
Beijing Horizon Tech Co., Ltd.
Wang Lei
Senior Product Manager
Tel: +86 136 8888 9999
Email: wanglei@horizontech.cn
Telegram: @wanglei_bd
Address: Chaoyang District, Beijing
"""
let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 28, weight: .medium),
    .foregroundColor: NSColor.black
]
text.draw(in: NSRect(x: 40, y: 40, width: 820, height: 440), withAttributes: attrs)
image.unlockFocus()
if let tiff = image.tiffRepresentation,
   let rep = NSBitmapImageRep(data: tiff),
   let png = rep.representation(using: .png, properties: [:]) {
    try png.write(to: URL(fileURLWithPath: "${imgPath}"))
}
`
  );

  execFileSync('swift', [swiftGen]);
  const extracted = await extractCustomerFromImage({
    imagePath: imgPath,
    visionBinaryPath: VISION_BIN,
    settings: { ai_provider: 'none' },
  });

  assert.equal(extracted.ocr_engine, 'macos-vision');
  assert.match(extracted.raw_ocr_text, /Wang Lei/);
  assert.equal(extracted.email, 'wanglei@horizontech.cn');
  assert.equal(extracted.telegram_username, 'wanglei_bd');
  assert.match(extracted.phone, /136\s*8888\s*9999/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Telegram post-scan follow-up notes, reply notes, and /note command append to customer notes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-tg-notes-'));
  const store = initDatabase(path.join(tmpDir, 'test.db'));
  const cust = store.createCustomer({ name: '张经理', company: '测试管道公司' });

  const tg = new TelegramService({
    store,
    uploadsDir: tmpDir,
    visionBinaryPath: VISION_BIN,
    getSettings: () => ({}),
  });
  const replies = [];
  tg.sendRawMessage = async (_chatId, text) => {
    replies.push(text);
    return { message_id: 900 + replies.length };
  };

  // Simulate recent card scan in chat 555
  tg.lastScannedByChat.set('555', { customerId: cust.id, at: Date.now() });
  tg.botMessageCustomerMap.set(888, cust.id);

  // 1. Follow-up plain text sent right after scanning photo
  await tg.handleIncomingMessage({
    message_id: 1,
    chat: { id: 555 },
    from: { username: 'operator', first_name: 'Op' },
    text: '展会认识，急需 IPS 316L 报价',
  });
  assert.equal(store.getCustomer(cust.id).notes, '展会认识，急需 IPS 316L 报价');

  // 2. Reply to bot confirmation message
  await tg.handleIncomingMessage({
    message_id: 2,
    chat: { id: 555 },
    from: { username: 'operator', first_name: 'Op' },
    reply_to_message: { message_id: 888, text: `客户资料 #${cust.id}` },
    text: '下周二安排寄样品',
  });
  assert.match(store.getCustomer(cust.id).notes, /下周二安排寄样品/);

  // 3. /note command with explicit ID
  await tg.handleIncomingMessage({
    message_id: 3,
    chat: { id: 555 },
    from: { username: 'operator', first_name: 'Op' },
    text: `/note ${cust.id} 预算 20 万`,
  });
  assert.match(store.getCustomer(cust.id).notes, /预算 20 万/);

  store.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('parseCSV and mapLeadRecordToCustomer handle quoted fields, emails, phones, and IPS GAS category', () => {
  const csv = [
    '市场,跟进顺序,业务类型,企业 / 跟进组,建议转接,公开业务依据,公开联络入口,核实与去重,建议首问,Suggested question,来源一',
    '阿联酋,技术核实,工程,Al Shola,迪拜 · 项目总监,帖中列 Gopinath Vilambil 为项目总监,info@alsholagas.ae,"总机 +971 4 396 1620。",是否限牌？,"Is it brand-locked, or open?",https://alsholagas.ae/',
  ].join('\n');
  const rows = parseCSV(csv);
  assert.equal(rows.length, 1);
  const mapped = mapLeadRecordToCustomer(rows[0], { neededProduct: 'IPS GAS', contactType: 'ZEP客户' });
  assert.equal(mapped.name, 'Gopinath Vilambil');
  assert.equal(mapped.company, 'Al Shola');
  assert.equal(mapped.needed_product, 'IPS GAS');
  assert.equal(mapped.contact_type, 'ZEP客户');
  assert.equal(mapped.email, 'info@alsholagas.ae');
  assert.equal(mapped.phone, '+971 4 396 1620');
  assert.equal(mapped.website, 'https://alsholagas.ae/');
  assert.equal(mapped.tags, '阿联酋, 技术核实, 工程');
  assert.match(mapped.notes, /Is it brand-locked, or open\?/);

  const genericCsv = [
    '姓名,公司,职位,电话,邮箱,标签,备注',
    '李总,华东管道工程,采购总监,13811112222,li@eastpipe.cn,VIP,需要报价单',
  ].join('\n');
  const gRows = parseCSV(genericCsv);
  const gMapped = mapLeadRecordToCustomer(gRows[0], { neededProduct: 'IPS Water', contactType: 'ZEP客户' });
  assert.equal(gMapped.name, '李总');
  assert.equal(gMapped.company, '华东管道工程');
  assert.equal(gMapped.needed_product, 'IPS Water');
  assert.equal(gMapped.contact_type, 'ZEP客户');
  assert.equal(gMapped.phone, '13811112222');
  assert.equal(gMapped.email, 'li@eastpipe.cn');
  assert.equal(gMapped.country, '中国');
});

test('detectCountry identifies countries from phone, website domain, email, and address', () => {
  assert.equal(detectCountry({ phone: '+966 50 280 8674' }), '沙特阿拉伯');
  assert.equal(detectCountry({ phone: '+971 4 396 1620' }), '阿联酋');
  assert.equal(detectCountry({ phone: '13800138000' }), '中国');
  assert.equal(detectCountry({ phone: '214-324-9311' }), '美国');
  assert.equal(detectCountry({ website: 'https://www.royalgas.ae/contact' }), '阿联酋');
  assert.equal(detectCountry({ website: 'https://gascom.sa/gas-system/' }), '沙特阿拉伯');
  assert.equal(detectCountry({ email: 'sales@example.co.uk' }), '英国');
  assert.equal(detectCountry({ website: 'https://asasmodon.com/', address: '沙特 · 利雅得' }), '沙特阿拉伯');
  assert.equal(extractWebsiteDomain('https://www.brothersgas.com/engineering-services/'), 'brothersgas.com');
});

test('parseBusinessCardText accurately extracts English uppercase cards with DIRECT/FAX/full-width parens', () => {
  const brassCard = [
    'BrassCraft',
    'DIRECT（248)374-3763',
    'FAX(248)305-6008',
    '（248)305-6000',
    'AMASCO COMPANY',
    'MELANIE HANAWAY',
    'PURCHASING SUPERVISOR',
    'E-mail:mhanaway@brasscrafthq.com',
    'Website:www.brasscraft.com',
    '39600 ORCHARD HILL PLACE, NOVI, MI 48375-5331',
  ].join('\n');
  const parsed1 = parseBusinessCardText(brassCard);
  assert.equal(parsed1.name, 'MELANIE HANAWAY');
  assert.equal(parsed1.title, 'PURCHASING SUPERVISOR');
  assert.equal(parsed1.company, 'AMASCO COMPANY');
  assert.equal(parsed1.email, 'mhanaway@brasscrafthq.com');
  assert.equal(parsed1.website, 'www.brasscraft.com');
  assert.match(parsed1.phone, /\(248\)374-3763/);
  assert.doesNotMatch(parsed1.phone, /305-6008/);
  assert.match(parsed1.address, /48375-5331/);
  assert.equal(parsed1.country, '美国');

  const arabaitCard = [
    'Baihaqi Ghazali',
    'Managing Director',
    'ARABAIT SDN BHD (1315304-U)',
    'No.17 Lorong Seri Gambut 2',
    'KJ Techno Industrial Park',
    '4100 Klang, Selangor, Malaysia',
    '016-3381643/019-2233646',
    '03-5166 0727',
    'baihaqi@arabait.com.my',
    'www.arabait.com.my',
  ].join('\n');
  const parsed2 = parseBusinessCardText(arabaitCard);
  assert.equal(parsed2.name, 'Baihaqi Ghazali');
  assert.equal(parsed2.title, 'Managing Director');
  assert.equal(parsed2.company, 'ARABAIT SDN BHD (1315304-U)');
  assert.equal(parsed2.email, 'baihaqi@arabait.com.my');
  assert.equal(parsed2.website, 'www.arabait.com.my');
  assert.match(parsed2.phone, /016-3381643/);
  assert.equal(parsed2.country, '马来西亚');
});

test('enhanceWithAI supports DeepSeek chat completions using OCR text reference', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedBody = null;
  let capturedAuth = '';

  globalThis.fetch = async (url, init) => {
    capturedUrl = url;
    capturedAuth = init?.headers?.Authorization || '';
    capturedBody = JSON.parse(init?.body || '{}');
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: '```json\n{"name":"Besiana Xhemaili","company":"Timikom","title":"Manager","email":"besianaxhemaili@gmail.com","website":"www.timikom.com"}\n```',
            },
          },
        ],
      }),
    };
  };

  try {
    const res = await enhanceWithAI({
      imagePath: path.join(ROOT_DIR, 'package.json'),
      ocrText: 'BESIANA XHEMAILI\nMANAGER\nbesianaxhemailiegmail.com\nwww.timikom.com',
      settings: {
        ai_provider: 'deepseek',
        ai_api_key: 'sk-test-deepseek',
      },
    });
    assert.equal(capturedUrl, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer sk-test-deepseek');
    assert.equal(capturedBody.model, 'deepseek-chat');
    assert.equal(capturedBody.response_format?.type, 'json_object');
    assert.equal(typeof capturedBody.messages[1].content, 'string');
    assert.equal(res.email, 'besianaxhemaili@gmail.com');
    assert.equal(res.company, 'Timikom');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Webhook API authenticates with token, ingests single & batch contacts, merges duplicates, and enforces disable toggle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-webhook-'));
  const { createApp } = await import('../src/server.js');
  const { app, store, getEffectiveSettings } = createApp({
    dataDir: path.join(tmpDir, 'data'),
    uploadsDir: path.join(tmpDir, 'uploads'),
  });

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const token = getEffectiveSettings().webhook_token;
  assert.ok(token && token.length >= 24, 'auto-generated webhook token should exist');

  try {
    // 1. Unauthorized without valid token
    const unauth = await fetch(`${baseUrl}/api/webhook/contacts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test User', email: 'test@example.com' }),
    });
    assert.equal(unauth.status, 401);

    // 2. Ping check succeeds with X-Webhook-Token
    const pingRes = await fetch(`${baseUrl}/api/webhook/ping`, {
      headers: { 'X-Webhook-Token': token },
    });
    assert.equal(pingRes.status, 200);
    const pingJson = await pingRes.json();
    assert.equal(pingJson.ok, true);

    // 3. Single contact with external field aliases (full_name, org, position, products array, linkedin)
    const pushOne = await fetch(`${baseUrl}/api/webhook/contacts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Token': token,
      },
      body: JSON.stringify({
        full_name: 'Tariq Al-Mansoor',
        org: 'Riyadh Gas Engineering',
        position: 'Procurement Lead',
        tel: '+966 50 555 0199',
        email: 'tariq@riyadhgas.sa',
        products: ['IPS GAS', 'IPS Valve'],
        type: '潜在客户',
        linkedin: 'https://linkedin.com/in/tariq',
        note: 'LinkedIn scraper lead',
        source: 'linkedin-bot',
        created_by: 'LeadBot',
      }),
    });
    assert.equal(pushOne.status, 201);
    const pushOneJson = await pushOne.json();
    assert.equal(pushOneJson.createdCount, 1);
    assert.equal(pushOneJson.results[0].customer.name, 'Tariq Al-Mansoor');
    assert.equal(pushOneJson.results[0].customer.country, '沙特阿拉伯');
    assert.equal(pushOneJson.results[0].customer.needed_product, 'IPS GAS, IPS Valve');
    assert.equal(pushOneJson.results[0].customer.source, 'linkedin-bot');
    assert.equal(pushOneJson.results[0].customer.created_by, 'LeadBot');

    // 4. Duplicate push merges new website/whatsapp/product/notes instead of duplicating
    const pushDup = await fetch(`${baseUrl}/api/webhook/contacts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        contacts: [
          {
            email: 'tariq@riyadhgas.sa',
            website: 'https://riyadhgas.sa',
            whatsapp: '+966 50 555 0199',
            needed_product: 'IPS 316L',
            notes: 'Confirmed budget Q1',
          },
          {
            company: 'Abu Dhabi Pipe Supply',
            phone: '+971 50 999 8877',
            website: 'https://adpipe.ae',
          },
          {
            notes: 'missing identifiers should be rejected cleanly',
          },
        ],
        default_needed_product: 'IPS GAS',
        default_created_by: 'ScraperBatch',
      }),
    });
    assert.equal(pushDup.status, 201);
    const pushDupJson = await pushDup.json();
    assert.equal(pushDupJson.total, 3);
    assert.equal(pushDupJson.mergedCount, 1);
    assert.equal(pushDupJson.createdCount, 1);
    assert.equal(pushDupJson.errorCount, 1);

    const mergedCustomer = store.getCustomer(pushOneJson.results[0].id);
    assert.equal(mergedCustomer.website, 'https://riyadhgas.sa');
    assert.equal(mergedCustomer.whatsapp, '+966 50 555 0199');
    assert.match(mergedCustomer.needed_product, /IPS 316L/);
    assert.match(mergedCustomer.notes, /LinkedIn scraper lead/);
    assert.match(mergedCustomer.notes, /Confirmed budget Q1/);

    // 5. Disabling webhook rejects requests with 403
    store.saveSettings({ webhook_enabled: '0' });
    const disabledRes = await fetch(`${baseUrl}/api/webhook/ping?token=${encodeURIComponent(token)}`);
    assert.equal(disabledRes.status, 403);
  } finally {
    server.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
