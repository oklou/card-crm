# CardCRM — 名片/照片扫描客户数据库（支持 Telegram 与 Excel 导出）

## 功能特性

1. **名片与照片扫描录入**
   - 内置 **macOS Vision 离线 OCR 引擎**（`bin/vision_ocr`，支持简体中文、繁体中文、英文、日文），无需任何外部 API 即可本地高速识别名片和照片中的文字，并自动提取：姓名、公司、职位、电话、邮箱、微信、Telegram 用户名、网站、地址。
   - 支持 **可选 AI 视觉增强**（Google Gemini / OpenAI 兼容接口），可在网页端「设置」中配置。
   - 自动检测重复客户（按手机号、邮箱、姓名）。

2. **兼容手机浏览器（Mobile-First）**
   - 手机浏览器访问同一局域网地址即可使用：
     - 📷 一键调用手机后置摄像头拍照扫描
     - 🖼️ 支持从相册批量选择多张名片/照片
     - 🎥 支持浏览器内实时摄像头取景拍照
     - 📱 底部导航栏、一键拨号 (`tel:`)、一键跳转 Telegram (`t.me/`)

3. **Telegram 双向联动交流**
   - 支持在「设置」中填写 Telegram Bot Token（长轮询模式，无需公网域名/HTTPS）。
   - **发名片给 Bot 自动建档**：在 Telegram 中给机器人发送名片照片，自动 OCR 识别并存入数据库。
   - **Telegram 命令行管理**：支持 `/search 关键词`、`/list`、`/stats`、`/export`（直接在 Telegram 里接收 Excel 文件）、`/bind 客户ID`。
   - **网页端消息中心**：实时查看和回复已绑定客户的 Telegram 消息，并支持把任意客户名片转发到指定 Telegram Chat ID。

4. **浏览器导出 Excel (`.xlsx`)**
   - 一键下载标准 `.xlsx` 文件，包含「客户信息 (Customers)」和「Telegram 交流记录」两个工作表，带表头样式、筛选与冻结首行，支持按搜索词或标签筛选导出。

## 启动方式

```bash
cd /Users/oklou/.gemini/antigravity/scratch/card-crm
npm install
npm run build:ocr   # 首次从源码拉取时编译 macOS Vision OCR 组件
npm start
```

启动后终端会打印：
- 本机访问地址：`http://localhost:3000`
- 手机局域网访问地址：`http://<你的局域网IP>:3000`

## 运行测试

```bash
npm test
```
