import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ExcelJS from 'exceljs';
import { createApp } from '../src/server.js';

test('HTTP API end-to-end: meta, scan upload, customer CRUD, and Excel export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardcrm-api-'));
  const dataDir = path.join(tmpDir, 'data');
  const uploadsDir = path.join(tmpDir, 'uploads');

  const { app, store } = createApp({ dataDir, uploadsDir });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Meta & HTML
    const metaResp = await fetch(`${baseUrl}/api/meta`);
    assert.equal(metaResp.status, 200);
    const meta = await metaResp.json();
    assert.equal(meta.visionReady, true);

    const htmlResp = await fetch(`${baseUrl}/`);
    assert.equal(htmlResp.status, 200);
    const html = await htmlResp.text();
    assert.match(html, /CardCRM/);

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
  .font: NSFont.systemFont(ofSize: 30, weight: .medium),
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

    const scanResp = await fetch(`${baseUrl}/api/scan`, { method: 'POST', body: fd });
    assert.equal(scanResp.status, 200);
    const scanData = await scanResp.json();
    assert.equal(scanData.saved, true);
    assert.equal(scanData.ocr_engine, 'macos-vision');
    assert.equal(scanData.extracted.email, 'haochen@nebula.cn');
    assert.equal(scanData.extracted.telegram_username, 'chenhao_tg');

    // 3. List & search customers + update with manual categories -> auto-added to dropdowns
    const listResp = await fetch(`${baseUrl}/api/customers?q=nebula`);
    assert.equal(listResp.status, 200);
    const listData = await listResp.json();
    assert.equal(listData.items.length, 1);

    const custId = listData.items[0].id;
    const updResp = await fetch(`${baseUrl}/api/customers/${custId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        needed_product: 'IPS GAS, IPS 316L',
        contact_type: '核心代理商',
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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'IPS GAS V2' }),
    });
    assert.equal(renameResp.status, 200);

    const filteredResp = await fetch(
      `${baseUrl}/api/customers?needed_product=${encodeURIComponent('IPS GAS V2')}&contact_type=${encodeURIComponent('核心代理商')}`
    );
    const filteredData = await filteredResp.json();
    assert.equal(filteredData.items.length, 1);

    // 4. Export Excel (.xlsx)
    const excelResp = await fetch(`${baseUrl}/api/export/excel`);
    assert.equal(excelResp.status, 200);
    assert.match(
      excelResp.headers.get('content-type'),
      /spreadsheetml\.sheet/
    );
    const buf = Buffer.from(await excelResp.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const sheet = wb.getWorksheet('客户信息 (Customers)');
    assert.equal(sheet.getCell('E2').value, 'IPS GAS V2, IPS 316L');
    assert.equal(sheet.getCell('F2').value, '核心代理商');
    assert.equal(sheet.getCell('H2').value, 'haochen@nebula.cn');
    assert.equal(sheet.getCell('J2').value, '@chenhao_tg');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
