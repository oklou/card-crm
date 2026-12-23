import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import { createApp } from '../src/server.js';

test('HTTP API end-to-end: auth, user roles, meta, scan upload, customer CRUD, and Excel export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-api-'));
  const dataDir = path.join(tmpDir, 'data');
  const uploadsDir = path.join(tmpDir, 'uploads');

  const { app, store } = createApp({ dataDir, uploadsDir, seedDefaults: false });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 0. Unauthenticated requests are blocked (401), HTML shell loads
    const unauthResp = await fetch(`${baseUrl}/api/meta`);
    assert.equal(unauthResp.status, 401);

    const htmlResp = await fetch(`${baseUrl}/`);
    assert.equal(htmlResp.status, 200);
    const html = await htmlResp.text();
    assert.match(html, /CardCRM/);

    // Wrong password rejected
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kanranhu@zep-tech.net', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    // Default admin login succeeds and returns session cookie
    const loginResp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kanranhu@zep-tech.net', password: '62790100' }),
    });
    assert.equal(loginResp.status, 200);
    const loginData = await loginResp.json();
    assert.equal(loginData.user.role, 'admin');
    const setCookie = loginResp.headers.get('set-cookie');
    assert.ok(setCookie);
    const adminCookie = setCookie.split(';')[0];

    // Admin creates a sales account
    const createSalesResp = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        email: 'sales1@zep-tech.net',
        name: '销售员小王',
        password: 'sales123',
        role: 'sales',
      }),
    });
    assert.equal(createSalesResp.status, 201);

    // Sales account logs in and cannot access admin-only routes (403)
    const salesLoginResp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sales1@zep-tech.net', password: 'sales123' }),
    });
    assert.equal(salesLoginResp.status, 200);
    const salesCookie = salesLoginResp.headers.get('set-cookie').split(';')[0];
    const salesAdminAttempt = await fetch(`${baseUrl}/api/users`, {
      headers: { Cookie: salesCookie },
    });
    assert.equal(salesAdminAttempt.status, 403);
    const salesSettingsAttempt = await fetch(`${baseUrl}/api/settings`, {
      headers: { Cookie: salesCookie },
    });
    assert.equal(salesSettingsAttempt.status, 403);

    // 1. Meta with admin cookie
    const metaResp = await fetch(`${baseUrl}/api/meta`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(metaResp.status, 200);
    const meta = await metaResp.json();
    assert.equal(meta.visionReady, true);
    assert.equal(meta.user.email, 'kanranhu@zep-tech.net');

    // 2. Render a Chinese+English business card image and POST to /api/scan
    const imgPath = path.join(tmpDir, 'card.png');
    const swiftGen = path.join(tmpDir, 'gen.swift');
    fs.writeFileSync(
      swiftGen,
      `
import AppKit
let size = NSSize(width: 960, height: 540)
let image = NSImage(size: size)
image.lockFocus()
NSColor.white.setFill()
NSRect(origin: .zero, size: size).fill()
let text = """
Shenzhen Nebula Tech Co., Ltd.
Chen Hao
Sales Director
Tel: 13800138000
Email: haochen@nebula.cn
Telegram: @chenhao_tg
"""
text.draw(in: NSRect(x: 40, y: 40, width: 880, height: 460), withAttributes: [
  .font: NSFont.systemFont(ofSize: 36, weight: .medium),
  .foregroundColor: NSColor.black
])
image.unlockFocus()
if let tiff = image.tiffRepresentation,
   let rep = NSBitmapImageRep(data: tiff),
   let png = rep.representation(using: .png, properties: [:]) {
    try png.write(to: URL(fileURLWithPath: "${imgPath}"))
}
`
    );
    execFileSync('swift', [swiftGen]);

    const fd = new FormData();
    fd.append('image', new Blob([fs.readFileSync(imgPath)], { type: 'image/png' }), 'card.png');
    fd.append('autoSave', 'true');

    const scanResp = await fetch(`${baseUrl}/api/scan`, {
      method: 'POST',
      headers: { Cookie: salesCookie },
      body: fd,
    });
    assert.equal(scanResp.status, 200);
    const scanData = await scanResp.json();
    assert.equal(scanData.saved, true);
    assert.equal(scanData.ocr_engine, 'macos-vision');
    assert.equal(scanData.extracted.email, 'haochen@nebula.cn');
    assert.match(scanData.extracted.telegram_username, /^chen[hn]ao_tg$/);
    assert.equal(scanData.extracted.created_by, '销售员小王');

    // 3. List & search customers + update with manual categories -> auto-added to dropdowns
    const listResp = await fetch(`${baseUrl}/api/customers?q=nebula`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(listResp.status, 200);
    const listData = await listResp.json();
    assert.equal(listData.items.length, 1);

    const custId = listData.items[0].id;
    const updResp = await fetch(`${baseUrl}/api/customers/${custId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        needed_product: 'IPS GAS, IPS 316L',
        contact_type: '核心代理商',
        whatsapp: '+86 13800138000',
        social_media: 'https://linkedin.com/in/chenhao',
      }),
    });
    assert.equal(updResp.status, 200);
    const updData = await updResp.json();
    assert.equal(updData.categories.product[0].name, 'IPS GAS');
    assert.equal(updData.categories.product[1].name, 'IPS 316L');
    assert.equal(updData.categories.contact_type[0].name, '核心代理商');

    // Admin renames product category via /api/categories/:id and filters by new name
    const prodCatId = updData.categories.product[0].id;
    const renameResp = await fetch(`${baseUrl}/api/categories/${prodCatId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'IPS GAS V2' }),
    });
    assert.equal(renameResp.status, 200);

    const filteredResp = await fetch(
      `${baseUrl}/api/customers?needed_product=${encodeURIComponent('IPS GAS V2')}&contact_type=${encodeURIComponent('核心代理商')}`,
      { headers: { Cookie: salesCookie } }
    );
    const filteredData = await filteredResp.json();
    assert.equal(filteredData.items.length, 1);

    // 4. Export Excel (.xlsx) with embedded card photo & Bundle (.zip) with Excel + photos
    const excelResp = await fetch(`${baseUrl}/api/export/excel`, {
      headers: { Cookie: salesCookie },
    });
    assert.equal(excelResp.status, 200);
    assert.match(
      excelResp.headers.get('content-type'),
      /spreadsheetml\.sheet/
    );
    const buf = Buffer.from(await excelResp.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    assert.ok(wb.model.media.length >= 1, 'exported Excel should embed the scanned card image');
    const sheet = wb.getWorksheet('客户信息 (Customers)');
    assert.equal(sheet.getCell('E2').value, 'IPS GAS V2, IPS 316L');
    assert.equal(sheet.getCell('F2').value, '核心代理商');
    assert.equal(sheet.getCell('H2').value, 'haochen@nebula.cn');
    assert.match(String(sheet.getCell('J2').value), /^@chen[hn]ao_tg$/);
    assert.equal(sheet.getCell('R2').value, '销售员小王');
    assert.equal(sheet.getCell('V2').value, '+86 13800138000');
    assert.equal(sheet.getCell('W2').value, 'https://linkedin.com/in/chenhao');

    const bundleResp = await fetch(`${baseUrl}/api/export/bundle`, {
      headers: { Cookie: salesCookie },
    });
    assert.equal(bundleResp.status, 200);
    assert.match(bundleResp.headers.get('content-type'), /application\/zip/);
    const zipBuf = Buffer.from(await bundleResp.arrayBuffer());
    assert.equal(zipBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
    assert.ok(zipBuf.includes(Buffer.from('photos/')));
    assert.ok(zipBuf.includes(Buffer.from('.xlsx')));

    // 5. Full backup export and import into a second fresh server instance
    const backupResp = await fetch(`${baseUrl}/api/backup/export`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(backupResp.status, 200);
    const backupBundle = await backupResp.json();
    assert.equal(backupBundle.customers.length, 1);
    assert.equal(backupBundle.uploads.length, 1);

    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-api2-'));
    const app2 = createApp({
      dataDir: path.join(tmpDir2, 'data'),
      uploadsDir: path.join(tmpDir2, 'uploads'),
      seedDefaults: false,
    });
    const server2 = await new Promise((resolve) => {
      const s = app2.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const base2 = `http://127.0.0.1:${server2.address().port}`;
      const login2 = await fetch(`${base2}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'kanranhu@zep-tech.net', password: '62790100' }),
      });
      const cookie2 = login2.headers.get('set-cookie').split(';')[0];

      const impResp = await fetch(`${base2}/api/backup/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
        body: JSON.stringify(backupBundle),
      });
      assert.equal(impResp.status, 200);
      const impData = await impResp.json();
      assert.equal(impData.summary.customers, 1);

      const list2 = await fetch(`${base2}/api/customers`, { headers: { Cookie: cookie2 } });
      const list2Data = await list2.json();
      assert.equal(list2Data.items.length, 1);
      assert.equal(list2Data.items[0].needed_product, 'IPS GAS V2, IPS 316L');
      assert.ok(fs.existsSync(path.join(tmpDir2, 'uploads', backupBundle.uploads[0].filename)));

      // 6. Web CSV import API (imports new leads & skips duplicates on re-import)
      const csvText = [
        '市场,跟进顺序,业务类型,企业 / 跟进组,建议转接,公开业务依据,公开联络入口,核实与去重,建议首问,Suggested question,来源一',
        '沙特,首联,渠道,Asas Al-Modon Trading,利雅得 · 采购经理,LPG管件,ameersk@asasmodon.com,,问题1,Question 1,https://asasmodon.com/',
        '阿联酋,跟进,工程,Brothers Gas,阿联酋 · LPG 工程事业部,LPG工程,电话 +971 56 508 8877,,问题2,Question 2,https://www.brothersgas.com/',
      ].join('\n');

      const csvImport1 = await fetch(`${base2}/api/customers/import-csv`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
        body: JSON.stringify({
          csvText,
          needed_product: 'IPS GAS',
          contact_type: 'ZEP客户',
          skipDuplicates: true,
        }),
      });
      assert.equal(csvImport1.status, 201);
      const csvData1 = await csvImport1.json();
      assert.equal(csvData1.insertedCount, 2);
      assert.equal(csvData1.skippedCount, 0);

      // Second import with same CSV skips duplicates
      const csvImport2 = await fetch(`${base2}/api/customers/import-csv`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
        body: JSON.stringify({
          csvText,
          needed_product: 'IPS GAS',
          contact_type: 'ZEP客户',
          skipDuplicates: true,
        }),
      });
      assert.equal(csvImport2.status, 201);
      const csvData2 = await csvImport2.json();
      assert.equal(csvData2.insertedCount, 0);
      assert.equal(csvData2.skippedCount, 2);
      assert.ok(csvData2.facets.countries.length >= 2);
      assert.ok(csvData2.facets.companies.length >= 2);
      assert.ok(csvData2.facets.websites.length >= 2);

      // 7. Filter by country, company, and website
      const byCountry = await fetch(
        `${base2}/api/customers?country=${encodeURIComponent('阿联酋')}`,
        { headers: { Cookie: cookie2 } }
      );
      const byCountryData = await byCountry.json();
      assert.equal(byCountryData.items.length, 1);
      assert.equal(byCountryData.items[0].company, 'Brothers Gas');

      const byWebsite = await fetch(
        `${base2}/api/customers?website=${encodeURIComponent('asasmodon.com')}`,
        { headers: { Cookie: cookie2 } }
      );
      const byWebsiteData = await byWebsite.json();
      assert.equal(byWebsiteData.items.length, 1);
      assert.equal(byWebsiteData.items[0].country, '沙特阿拉伯');

      const byCompany = await fetch(
        `${base2}/api/customers?company=${encodeURIComponent('Brothers Gas')}`,
        { headers: { Cookie: cookie2 } }
      );
      const byCompanyData = await byCompany.json();
      assert.equal(byCompanyData.items.length, 1);

      assert.ok(csvData2.facets.creators.length >= 1);
      assert.ok(csvData2.facets.dates.length >= 1);
      const creatorName = csvData2.facets.creators[0].name;
      const dateStr = csvData2.facets.dates[0].name;
      const byCreatorAndDate = await fetch(
        `${base2}/api/customers?created_by=${encodeURIComponent(creatorName)}&created_date=${encodeURIComponent(dateStr)}`,
        { headers: { Cookie: cookie2 } }
      );
      const byCreatorAndDateData = await byCreatorAndDate.json();
      assert.ok(byCreatorAndDateData.items.length >= 1);
    } finally {
      await new Promise((resolve) => server2.close(resolve));
      app2.store.close();
      fs.rmSync(tmpDir2, { recursive: true, force: true });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
