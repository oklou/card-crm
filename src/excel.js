import ExcelJS from 'exceljs';

export async function generateCustomersExcel(customers, messages = []) {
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
    { header: '名片图片', key: 'image_path', width: 28 },
    { header: '录入人', key: 'created_by', width: 18 },
    { header: '创建时间', key: 'created_at', width: 20 },
    { header: '更新时间', key: 'updated_at', width: 20 },
    { header: '国家', key: 'country', width: 16 },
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

  customers.forEach((c, idx) => {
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
      image_path: c.image_path || '',
      created_by: c.created_by || '',
      created_at: c.created_at || '',
      updated_at: c.updated_at || '',
      country: c.country || '',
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
  });

  sheet.autoFilter = {
    from: 'A1',
    to: `U${Math.max(customers.length + 1, 1)}`,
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
