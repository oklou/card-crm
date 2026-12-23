import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';

function getImageDimensions(buf, ext) {
  try {
    if (ext === 'png' && buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (ext === 'jpeg' && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) break;
        const marker = buf[i + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        i += 2 + len;
      }
    }
  } catch {
    // ignore malformed header
  }
  return { width: 150, height: 90 };
}

function fitThumbSize(origW, origH, maxW = 155, maxH = 88) {
  const w = origW || maxW;
  const h = origH || maxH;
  const ratio = Math.min(maxW / w, maxH / h, 1);
  return {
    width: Math.max(40, Math.round(w * ratio)),
    height: Math.max(30, Math.round(h * ratio)),
  };
}

export async function generateCustomersExcel(customers, messages = [], { uploadsDir = null } = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CardCRM';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('客户信息 (Customers)', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'ID', key: 'id', width: 8 },
    { header: '姓名', key: 'name', width: 16 },
    { header: '公司', key: 'company', width: 28 },
    { header: '职位', key: 'title', width: 18 },
    { header: '需求产品', key: 'needed_product', width: 20 },
    { header: '联系人类型', key: 'contact_type', width: 18 },
    { header: '电话', key: 'phone', width: 22 },
    { header: '邮箱', key: 'email', width: 26 },
    { header: '微信', key: 'wechat', width: 18 },
    { header: 'Telegram 用户名', key: 'telegram_username', width: 20 },
    { header: 'Telegram Chat ID', key: 'telegram_chat_id', width: 18 },
    { header: '网站', key: 'website', width: 24 },
    { header: '地址', key: 'address', width: 34 },
    { header: '标签', key: 'tags', width: 18 },
    { header: '备注', key: 'notes', width: 30 },
    { header: '来源', key: 'source', width: 12 },
    { header: '名片照片', key: 'image_path', width: 26 },
    { header: '录入人', key: 'created_by', width: 18 },
    { header: '创建时间', key: 'created_at', width: 20 },
    { header: '更新时间', key: 'updated_at', width: 20 },
    { header: '国家', key: 'country', width: 16 },
    { header: 'WhatsApp', key: 'whatsapp', width: 20 },
    { header: '其他社交媒体', key: 'social_media', width: 28 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF2563EB' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF1D4ED8' } },
    };
  });

  const IMAGE_COL_IDX = 16; // 0-indexed column Q ('名片照片')

  customers.forEach((c, idx) => {
    let embeddedBuffer = null;
    let embeddedExt = null;

    if (uploadsDir && c.image_path) {
      const localPath = path.join(uploadsDir, path.basename(String(c.image_path)));
      if (fs.existsSync(localPath)) {
        const ext = path.extname(localPath).toLowerCase();
        if (ext === '.jpg' || ext === '.jpeg') embeddedExt = 'jpeg';
        else if (ext === '.png') embeddedExt = 'png';
        else if (ext === '.gif') embeddedExt = 'gif';
        if (embeddedExt) {
          try {
            embeddedBuffer = fs.readFileSync(localPath);
          } catch {
            embeddedBuffer = null;
          }
        }
      }
    }

    const row = sheet.addRow({
      id: c.id,
      name: c.name || '',
      company: c.company || '',
      title: c.title || '',
      needed_product: c.needed_product || '',
      contact_type: c.contact_type || '',
      phone: c.phone || '',
      email: c.email || '',
      wechat: c.wechat || '',
      telegram_username: c.telegram_username ? `@${c.telegram_username.replace(/^@+/, '')}` : '',
      telegram_chat_id: c.telegram_chat_id || '',
      website: c.website || '',
      address: c.address || '',
      tags: c.tags || '',
      notes: c.notes || '',
      source: c.source || '',
      image_path: embeddedBuffer ? '' : c.image_path || '',
      created_by: c.created_by || '',
      created_at: c.created_at || '',
      updated_at: c.updated_at || '',
      country: c.country || '',
      whatsapp: c.whatsapp || '',
      social_media: c.social_media || '',
    });

    row.alignment = { vertical: 'middle', wrapText: true };
    if (idx % 2 === 1) {
      row.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      });
    }

    if (embeddedBuffer && embeddedExt) {
      const dims = getImageDimensions(embeddedBuffer, embeddedExt);
      const fit = fitThumbSize(dims.width, dims.height);
      const imageId = workbook.addImage({
        buffer: embeddedBuffer,
        extension: embeddedExt,
      });
      sheet.addImage(imageId, {
        tl: { col: IMAGE_COL_IDX + 0.08, row: row.number - 1 + 0.08 },
        ext: { width: fit.width, height: fit.height },
        editAs: 'oneCell',
      });
      row.height = Math.max(68, Math.ceil(fit.height * 0.78) + 8);
    }
  });

  sheet.autoFilter = {
    from: 'A1',
    to: `W${Math.max(customers.length + 1, 1)}`,
  };

  if (messages && messages.length > 0) {
    const msgSheet = workbook.addWorksheet('Telegram 交流记录', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    msgSheet.columns = [
      { header: 'ID', key: 'id', width: 8 },
      { header: '客户姓名', key: 'customer_name', width: 16 },
      { header: '公司', key: 'customer_company', width: 22 },
      { header: '方向', key: 'direction', width: 10 },
      { header: 'Chat ID', key: 'chat_id', width: 16 },
      { header: '用户名', key: 'username', width: 18 },
      { header: '发送者', key: 'sender_name', width: 16 },
      { header: '消息类型', key: 'message_type', width: 12 },
      { header: '内容', key: 'content', width: 45 },
      { header: '时间', key: 'created_at', width: 20 },
    ];
    const mHeader = msgSheet.getRow(1);
    mHeader.height = 24;
    mHeader.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    for (const m of messages) {
      msgSheet.addRow({
        id: m.id,
        customer_name: m.customer_name || '',
        customer_company: m.customer_company || '',
        direction: m.direction === 'out' ? '发送' : '收到',
        chat_id: m.chat_id || '',
        username: m.username ? `@${m.username}` : '',
        sender_name: m.sender_name || '',
        message_type: m.message_type || 'text',
        content: m.content || '',
        created_at: m.created_at || '',
      });
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
