import fs from 'node:fs';
import path from 'node:path';
import { extractCustomerFromImage } from './ocr.js';
import { generateCustomersExcel } from './excel.js';

export class TelegramService {
  constructor({ store, uploadsDir, visionBinaryPath, getSettings }) {
    this.store = store;
    this.uploadsDir = uploadsDir;
    this.visionBinaryPath = visionBinaryPath;
    this.getSettings = getSettings;

    this.running = false;
    this.polling = false;
    this.offset = 0;
    this.botInfo = null;
    this.lastError = '';
    this.abortController = null;
    this.sseClients = new Set();
    this.lastScannedByChat = new Map();
    this.botMessageCustomerMap = new Map();
  }

  addSSEClient(res) {
    this.sseClients.add(res);
    res.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  getToken() {
    const s = this.getSettings();
    return (s.telegram_bot_token || '').trim();
  }

  getStatus() {
    return {
      configured: Boolean(this.getToken()),
      running: this.running,
      bot: this.botInfo,
      lastError: this.lastError,
    };
  }

  async apiCall(method, body = null, isFormData = false) {
    const token = this.getToken();
    if (!token) throw new Error('Telegram Bot Token 未配置');
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const opts = {
      method: 'POST',
      signal: this.abortController?.signal,
    };
    if (body) {
      if (isFormData) {
        opts.body = body;
      } else {
        opts.headers = { 'Content-Type': 'application/json' };
        opts.body = JSON.stringify(body);
      }
    }
    const resp = await fetch(url, opts);
    const json = await resp.json();
    if (!json.ok) {
      throw new Error(json.description || `Telegram API error (${method})`);
    }
    return json.result;
  }

  async start() {
    const token = this.getToken();
    if (!token) {
      this.running = false;
      this.botInfo = null;
      return this.getStatus();
    }
    if (this.running) {
      await this.stop();
    }

    this.abortController = new AbortController();
    this.lastError = '';
    try {
      this.botInfo = await this.apiCall('getMe');
      this.running = true;
      this.broadcast('telegram_status', this.getStatus());
      this.pollLoop();
      return this.getStatus();
    } catch (err) {
      this.running = false;
      this.lastError = err.message;
      this.broadcast('telegram_status', this.getStatus());
      throw err;
    }
  }

  async stop() {
    this.running = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.broadcast('telegram_status', this.getStatus());
  }

  async pollLoop() {
    if (this.polling) return;
    this.polling = true;
    while (this.running) {
      try {
        const updates = await this.apiCall('getUpdates', {
          offset: this.offset,
          timeout: 25,
          allowed_updates: ['message'],
        });
        this.lastError = '';
        for (const update of updates) {
          this.offset = update.update_id + 1;
          if (update.message) {
            await this.handleIncomingMessage(update.message);
          }
        }
      } catch (err) {
        if (!this.running || err.name === 'AbortError') break;
        this.lastError = err.message;
        this.broadcast('telegram_status', this.getStatus());
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    this.polling = false;
  }

  async downloadFile(fileId, extHint = '.jpg') {
    const token = this.getToken();
    const fileInfo = await this.apiCall('getFile', { file_id: fileId });
    const fileUrl = `https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`;
    const resp = await fetch(fileUrl);
    if (!resp.ok) throw new Error(`Failed to download Telegram file: ${resp.status}`);
    const arrayBuffer = await resp.arrayBuffer();
    const ext = path.extname(fileInfo.file_path) || extHint;
    const filename = `tg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`;
    const dest = path.join(this.uploadsDir, filename);
    fs.writeFileSync(dest, Buffer.from(arrayBuffer));
    return { filename, dest, publicPath: `/uploads/${filename}` };
  }

  formatCustomerSummary(c) {
    const lines = [`📇 *客户资料 #${c.id}*`];
    if (c.name) lines.push(`👤 姓名: ${c.name}`);
    if (c.company) lines.push(`🏢 公司: ${c.company}`);
    if (c.title) lines.push(`💼 职位: ${c.title}`);
    if (c.needed_product) lines.push(`📦 需求产品: ${c.needed_product}`);
    if (c.contact_type) lines.push(`🪪 联系人类型: ${c.contact_type}`);
    if (c.country) lines.push(`🌍 国家: ${c.country}`);
    if (c.phone) lines.push(`📞 电话: ${c.phone}`);
    if (c.email) lines.push(`✉️ 邮箱: ${c.email}`);
    if (c.wechat) lines.push(`💬 微信: ${c.wechat}`);
    if (c.whatsapp) lines.push(`📱 WhatsApp: ${c.whatsapp}`);
    if (c.social_media) lines.push(`🔗 其他社交: ${c.social_media}`);
    if (c.telegram_username) lines.push(`✈️ Telegram: @${c.telegram_username}`);
    if (c.website) lines.push(`🌐 网站: ${c.website}`);
    if (c.address) lines.push(`📍 地址: ${c.address}`);
    if (c.tags) lines.push(`🏷️ 标签: ${c.tags}`);
    if (c.notes) lines.push(`📝 备注: ${c.notes}`);
    return lines.join('\n');
  }

  async handleIncomingMessage(msg) {
    const chatId = String(msg.chat.id);
    const username = msg.from?.username || '';
    const senderName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || username || chatId;
    const text = (msg.text || msg.caption || '').trim();

    // Check /start cust_<id> deep link to bind customer chat_id automatically
    if (text.startsWith('/start')) {
      const arg = text.split(/\s+/)[1] || '';
      if (arg.startsWith('cust_')) {
        const custId = Number(arg.slice(5));
        const cust = this.store.getCustomer(custId);
        if (cust) {
          this.store.updateCustomer(custId, {
            telegram_chat_id: chatId,
            telegram_username: cust.telegram_username || username,
          });
          this.store.logMessage({
            customer_id: custId,
            chat_id: chatId,
            username,
            sender_name: senderName,
            direction: 'in',
            message_type: 'text',
            content: text,
            telegram_message_id: msg.message_id,
          });
          this.broadcast('telegram_message', { chatId, customerId: custId });
          await this.sendMessage(
            chatId,
            `✅ 已关联客户档案：${cust.name || '#' + custId} (${cust.company || '未填写公司'})\n您现在可以直接在这里收发消息。`,
            { customerId: custId, log: true }
          );
          return;
        }
      }

      const helpText = [
        '👋 欢迎使用 *CardCRM 智能名片客户助手*！',
        '',
        '您可以直接发送：',
        '📸 *名片照片 / 含文字照片* — 自动 OCR 识别并保存到客户数据库',
        '📝 *发送文字备注* — 发完名片后 5 分钟内直接发送文字，或回复识别结果，自动记入该客户「备注」栏',
        '📝 `/note [客户ID] 备注内容` — 手动给客户追加备注（不填 ID 默认最近扫描的客户）',
        '🔎 `/search 关键词` — 搜索客户信息',
        '📋 `/list` — 查看最近 10 位客户',
        '📊 `/stats` — 查看数据库统计',
        '📥 `/export` — 导出并发送 Excel (.xlsx) 文件',
        '🔗 `/bind 客户ID` — 将当前聊天绑定到指定客户档案',
        '',
        `当前您的 Chat ID: \`${chatId}\``,
      ].join('\n');
      await this.sendRawMessage(chatId, helpText);
      return;
    }

    if (text.startsWith('/note')) {
      const rest = text.replace(/^\/note\s*/i, '').trim();
      if (!rest) {
        await this.sendRawMessage(
          chatId,
          '📝 用法：\n• `/note 备注内容`（添加到最近刚扫描的客户）\n• `/note 客户ID 备注内容`（添加到指定客户）'
        );
        return;
      }

      let targetId = null;
      let noteContent = rest;
      const idMatch = rest.match(/^#?(\d+)\s+([\s\S]+)$/);
      if (idMatch) {
        const candidateId = Number(idMatch[1]);
        if (this.store.getCustomer(candidateId)) {
          targetId = candidateId;
          noteContent = idMatch[2].trim();
        }
      }
      if (!targetId) {
        targetId = this.lastScannedByChat.get(chatId)?.customerId || null;
      }
      if (!targetId) {
        await this.sendRawMessage(chatId, '❌ 请先发送名片照片，或指定客户 ID：`/note 1 客户需要IPS 316L报价`');
        return;
      }

      const updated = this.store.appendCustomerNote(targetId, noteContent);
      if (!updated) {
        await this.sendRawMessage(chatId, `❌ 未找到客户 #${targetId}`);
        return;
      }
      this.store.logMessage({
        customer_id: updated.id,
        chat_id: chatId,
        username,
        sender_name: senderName,
        direction: 'in',
        message_type: 'text',
        content: `[备注] ${noteContent}`,
        telegram_message_id: msg.message_id,
      });
      this.broadcast('customer_updated', updated);
      this.broadcast('telegram_message', { chatId, customerId: updated.id });
      await this.sendRawMessage(
        chatId,
        `✅ 已添加到客户 #${updated.id} *${updated.name || '未命名'}* 的备注栏：\n📝 ${updated.notes}`
      );
      return;
    }

    if (text.startsWith('/bind')) {
      const idStr = text.split(/\s+/)[1];
      const custId = Number(idStr);
      const cust = custId ? this.store.getCustomer(custId) : null;
      if (!cust) {
        await this.sendRawMessage(chatId, '❌ 请提供有效的客户 ID，例如：`/bind 1`');
        return;
      }
      this.store.updateCustomer(custId, {
        telegram_chat_id: chatId,
        telegram_username: cust.telegram_username || username,
      });
      await this.sendRawMessage(chatId, `✅ 已将当前 Telegram 对话绑定到客户 #${cust.id} ${cust.name || ''}`);
      this.broadcast('customer_updated', { id: custId });
      return;
    }

    if (text === '/stats') {
      const s = this.store.getStats();
      await this.sendRawMessage(
        chatId,
        `📊 *客户数据库统计*\n• 总客户数: ${s.totalCustomers}\n• 已关联 Telegram: ${s.tgConnected}\n• 今日新增: ${s.recentToday}\n• 交流消息数: ${s.totalMessages}`
      );
      return;
    }

    if (text === '/list') {
      const list = this.store.listCustomers({ limit: 10 });
      if (!list.length) {
        await this.sendRawMessage(chatId, '📭 当前客户数据库为空，请发送一张名片照片试试！');
        return;
      }
      const lines = list.map(
        (c) => `• #${c.id} *${c.name || '未命名'}* ${c.company ? `- ${c.company}` : ''} ${c.phone ? `(${c.phone})` : ''}`
      );
      await this.sendRawMessage(chatId, `📋 *最近 10 位客户*\n${lines.join('\n')}`);
      return;
    }

    if (text.startsWith('/search')) {
      const q = text.replace(/^\/search\s*/i, '').trim();
      if (!q) {
        await this.sendRawMessage(chatId, '🔎 用法：`/search 关键词`');
        return;
      }
      const hits = this.store.listCustomers({ q, limit: 8 });
      if (!hits.length) {
        await this.sendRawMessage(chatId, `未找到包含 "${q}" 的客户。`);
        return;
      }
      const summary = hits.map((c) => this.formatCustomerSummary(c)).join('\n\n────────\n\n');
      await this.sendRawMessage(chatId, summary);
      return;
    }

    if (text === '/export') {
      const customers = this.store.listCustomers({ limit: 10000 });
      const messages = this.store.listMessages({ limit: 10000 });
      const buffer = await generateCustomersExcel(customers, messages, { uploadsDir: this.uploadsDir });
      await this.sendDocumentBuffer(
        chatId,
        buffer,
        `customers_${new Date().toISOString().slice(0, 10)}.xlsx`,
        `📊 已导出 ${customers.length} 条客户记录`
      );
      return;
    }

    // Handle photo (business card or image sent to bot)
    if (msg.photo && msg.photo.length > 0) {
      const largest = msg.photo[msg.photo.length - 1];
      const file = await this.downloadFile(largest.file_id, '.jpg');
      const settings = this.getSettings();
      const extracted = await extractCustomerFromImage({
        imagePath: file.dest,
        visionBinaryPath: this.visionBinaryPath,
        settings,
      });

      const created = this.store.createCustomer({
        ...extracted,
        notes: text ? `${text}${extracted.notes ? '\n' + extracted.notes : ''}` : extracted.notes,
        image_path: file.publicPath,
        source: 'telegram',
        created_by: `Telegram:${senderName}`,
      });

      this.lastScannedByChat.set(chatId, { customerId: created.id, at: Date.now() });

      this.store.logMessage({
        customer_id: created.id,
        chat_id: chatId,
        username,
        sender_name: senderName,
        direction: 'in',
        message_type: 'photo',
        content: text || '[发送了一张名片/照片]',
        media_path: file.publicPath,
        telegram_message_id: msg.message_id,
      });

      this.broadcast('customer_created', created);
      this.broadcast('telegram_message', { chatId, customerId: created.id });

      const sentMsg = await this.sendRawMessage(
        chatId,
        `✅ *名片识别成功并已入库！*\n\n${this.formatCustomerSummary(created)}\n\n💡 *补充备注*：5 分钟内直接发送文字（或回复本条消息 / 发送 \`/note 备注内容\`），将自动存入该客户的「备注」栏。`
      );
      if (sentMsg?.message_id) {
        this.botMessageCustomerMap.set(sentMsg.message_id, created.id);
      }
      return;
    }

    // Check if replying to a Bot customer summary message -> append to that customer's notes
    if (msg.reply_to_message && text && !text.startsWith('/')) {
      let replyCustId = this.botMessageCustomerMap.get(msg.reply_to_message.message_id) || null;
      if (!replyCustId && msg.reply_to_message.text) {
        const m = msg.reply_to_message.text.match(/客户资料\s*#(\d+)/);
        if (m) replyCustId = Number(m[1]);
      }
      if (replyCustId) {
        const updated = this.store.appendCustomerNote(replyCustId, text);
        if (updated) {
          this.lastScannedByChat.set(chatId, { customerId: updated.id, at: Date.now() });
          const logged = this.store.logMessage({
            customer_id: updated.id,
            chat_id: chatId,
            username,
            sender_name: senderName,
            direction: 'in',
            message_type: 'text',
            content: `[备注] ${text}`,
            telegram_message_id: msg.message_id,
          });
          this.broadcast('customer_updated', updated);
          this.broadcast('telegram_message', { chatId, customerId: updated.id, message: logged });
          await this.sendRawMessage(
            chatId,
            `📝 已将备注添加到客户 #${updated.id} *${updated.name || '未命名'}*：\n${updated.notes}`
          );
          return;
        }
      }
    }

    // Normal text message -> associate with existing bound customer if matched
    const matchedCustomer = this.store.findCustomerByTelegram(chatId, username);
    if (matchedCustomer && !matchedCustomer.telegram_chat_id) {
      this.store.updateCustomer(matchedCustomer.id, { telegram_chat_id: chatId });
    }

    // If not a bound customer chat, check if a business card was recently scanned in this chat (within 5 min) -> save as note!
    const recentScan = this.lastScannedByChat.get(chatId);
    if (!matchedCustomer && recentScan && text && !text.startsWith('/') && Date.now() - recentScan.at < 5 * 60 * 1000) {
      const updated = this.store.appendCustomerNote(recentScan.customerId, text);
      if (updated) {
        recentScan.at = Date.now();
        const logged = this.store.logMessage({
          customer_id: updated.id,
          chat_id: chatId,
          username,
          sender_name: senderName,
          direction: 'in',
          message_type: 'text',
          content: `[备注] ${text}`,
          telegram_message_id: msg.message_id,
        });
        this.broadcast('customer_updated', updated);
        this.broadcast('telegram_message', { chatId, customerId: updated.id, message: logged });
        await this.sendRawMessage(
          chatId,
          `📝 已将客户备注写入 #${updated.id} *${updated.name || '未命名'}*：\n${updated.notes}`
        );
        return;
      }
    }

    const logged = this.store.logMessage({
      customer_id: matchedCustomer ? matchedCustomer.id : null,
      chat_id: chatId,
      username,
      sender_name: senderName,
      direction: 'in',
      message_type: 'text',
      content: text || '[非文本消息]',
      telegram_message_id: msg.message_id,
    });

    this.broadcast('telegram_message', {
      chatId,
      customerId: matchedCustomer ? matchedCustomer.id : null,
      message: logged,
    });
  }

  async sendRawMessage(chatId, text) {
    try {
      return await this.apiCall('sendMessage', {
        chat_id: String(chatId),
        text,
        parse_mode: 'Markdown',
      });
    } catch {
      // Fallback without Markdown if special chars fail Markdown parsing
      return await this.apiCall('sendMessage', {
        chat_id: String(chatId),
        text,
      });
    }
  }

  async sendMessage(chatId, text, { customerId = null, log = true } = {}) {
    const sent = await this.sendRawMessage(chatId, text);
    let logged = null;
    if (log) {
      const cust = customerId ? this.store.getCustomer(customerId) : this.store.findCustomerByTelegram(chatId);
      logged = this.store.logMessage({
        customer_id: cust ? cust.id : customerId,
        chat_id: String(chatId),
        username: cust?.telegram_username || '',
        sender_name: this.botInfo?.first_name || 'Bot',
        direction: 'out',
        message_type: 'text',
        content: text,
        telegram_message_id: sent?.message_id || null,
      });
      this.broadcast('telegram_message', {
        chatId: String(chatId),
        customerId: cust ? cust.id : customerId,
        message: logged,
      });
    }
    return { sent, logged };
  }

  async sendCustomerCard(chatId, customer) {
    const caption = this.formatCustomerSummary(customer);
    if (customer.image_path) {
      const localPath = path.join(this.uploadsDir, path.basename(customer.image_path));
      if (fs.existsSync(localPath)) {
        const form = new FormData();
        form.append('chat_id', String(chatId));
        form.append('caption', caption.slice(0, 1024));
        const blob = new Blob([fs.readFileSync(localPath)]);
        form.append('photo', blob, path.basename(localPath));
        const sent = await this.apiCall('sendPhoto', form, true);
        this.store.logMessage({
          customer_id: customer.id,
          chat_id: String(chatId),
          username: customer.telegram_username || '',
          sender_name: this.botInfo?.first_name || 'Bot',
          direction: 'out',
          message_type: 'card_share',
          content: `[分享客户名片] ${customer.name || '#' + customer.id}`,
          media_path: customer.image_path,
          telegram_message_id: sent?.message_id || null,
        });
        this.broadcast('telegram_message', { chatId: String(chatId), customerId: customer.id });
        return sent;
      }
    }
    return this.sendMessage(chatId, caption, { customerId: customer.id, log: true });
  }

  async sendDocumentBuffer(chatId, buffer, filename, caption = '') {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) form.append('caption', caption);
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    form.append('document', blob, filename);
    return this.apiCall('sendDocument', form, true);
  }
}
