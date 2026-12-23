import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { detectCountry } from './country.js';

const execFileAsync = promisify(execFile);

const RAPID_OCR_SCRIPT = path.resolve(import.meta.dirname, '..', 'bin', 'rapid_ocr.py');
const VENV_PYTHON_PATH = path.resolve(import.meta.dirname, '..', '.ocr-venv', 'bin', 'python');

function scoreOcrTextQuality(text) {
  if (!text) return 0;
  let score = 0;
  for (const ch of text) {
    if (/[a-zA-Z0-9@.+-]/.test(ch)) score += 1.2;
    else if (/[\u4e00-\u9fa5]/.test(ch)) score += 1.0;
    else if (/[\s,:;()/]/.test(ch)) score += 0.1;
    else score -= 0.8;
  }
  return score;
}

export async function runRapidOCR(imagePath, rapidScriptPath = RAPID_OCR_SCRIPT) {
  if (!fs.existsSync(rapidScriptPath)) {
    throw new Error(`rapid_ocr.py not found at ${rapidScriptPath}`);
  }
  const pythonCandidates = [
    process.env.CARDCRM_OCR_PYTHON,
    fs.existsSync(VENV_PYTHON_PATH) ? VENV_PYTHON_PATH : null,
    'python3',
  ].filter(Boolean);

  let lastErr = null;
  for (const pyBin of pythonCandidates) {
    try {
      const { stdout } = await execFileAsync(pyBin, [rapidScriptPath, imagePath], {
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout.trim());
      if (parsed.error) {
        throw new Error(parsed.error);
      }
      return {
        text: parsed.text || '',
        lines: Array.isArray(parsed.lines) ? parsed.lines : [],
        engine: 'rapidocr',
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('RapidOCR failed');
}

export async function runTesseractOCR(imagePath) {
  const configs = [
    { lang: 'eng', psm: '3' },
    { lang: 'chi_sim+eng', psm: '3' },
    { lang: 'chi_sim+chi_tra+eng', psm: '6' },
  ];
  let bestResult = null;
  let bestScore = -Infinity;
  let lastErr = null;

  for (const { lang, psm } of configs) {
    try {
      const { stdout } = await execFileAsync(
        'tesseract',
        [imagePath, 'stdout', '-l', lang, '--oem', '1', '--psm', psm],
        { timeout: 25000, maxBuffer: 4 * 1024 * 1024 }
      );
      const text = (stdout || '').trim();
      const qScore = scoreOcrTextQuality(text);
      if (!bestResult || qScore > bestScore) {
        const lines = text
          .split(/\r?\n/)
          .map((t) => t.trim())
          .filter(Boolean)
          .map((t) => ({ text: t, confidence: 0.75 }));
        bestResult = { text, lines, engine: `tesseract(${lang})` };
        bestScore = qScore;
      }
    } catch (err) {
      lastErr = err;
    }
  }
  if (bestResult) return bestResult;
  throw lastErr || new Error('Tesseract OCR failed');
}

export async function runVisionOCR(imagePath, visionBinaryPath) {
  if (process.platform === 'darwin' && fs.existsSync(visionBinaryPath)) {
    const { stdout } = await execFileAsync(visionBinaryPath, [imagePath], {
      timeout: 25000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout.trim());
    if (parsed.error) {
      throw new Error(parsed.error);
    }
    return {
      text: parsed.text || '',
      lines: Array.isArray(parsed.lines) ? parsed.lines : [],
      engine: 'macos-vision',
    };
  }

  // Linux / Debian: prefer RapidOCR (PP-OCRv4), fall back to Tesseract OCR
  try {
    return await runRapidOCR(imagePath);
  } catch (rapidErr) {
    try {
      return await runTesseractOCR(imagePath);
    } catch (tessErr) {
      return {
        text: '',
        lines: [],
        engine: 'none',
        warning: `未检测到本地 OCR 引擎 (${rapidErr.message}; ${tessErr.message})，可在设置中配置 AI 视觉增强`,
      };
    }
  }
}

const COMPANY_PATTERN =
  /(公司|集团|科技|网络|信息|贸易|实业|咨询|设计|工作室|研究院|大学|银行|医院|有限|股份|中心|协会|事务所|Co\.?,?\s*Ltd|Sdn\.?\s*Bhd\.?|Pte\.?\s*Ltd\.?|Ltd\.?|Inc\.?|Corp\.?|LLC|GmbH|B\.?V\.?|Group|Company|Technologies|Technology|Enterprises?|Trading|Industrial|Industries|Engineering|Manufacturing|Supply|Studio|Solutions|Systems|Lab)/i;
const TITLE_PATTERN =
  /(CEO|CTO|CFO|COO|CMO|CIO|VP|Director|Manager|Supervisor|Purchas(?:ing|er)|Procurement|Buyer|Coordinator|Representative|Executive|Officer|Engineer|Founder|Co-Founder|Partner|President|Head|Lead|Specialist|Consultant|Architect|Administrator|Assistant|总裁|副总裁|总经理|副总经理|总监|经理|主管|采购|顾问|工程师|架构师|创始人|联合创始人|合伙人|董事长|主任|专家|研究员|教授|博士|销售|市场|商务|运营|产品|负责人)/i;
const ADDRESS_PATTERN =
  /(^(?:地址|办公地址|公司地址|Add(?:ress)?)[:：\s]|(?:\d+号|\d+室|\d+楼|\d+层|大厦|广场|园区|街道|大道|大街|路\d*|省.*市|市.*区|Ave\.?|Street|St\.?|Road|Rd\.?|Place|Pl\.?|Blvd\.?|Lane|Ln\.?|Drive|Dr\.?|Lorong|Industrial\s*Park|Floor|Suite|Building|Bldg|District|China|Beijing|Shanghai|Shenzhen|Guangzhou|Hangzhou|Hong Kong|Singapore|Tokyo|Malaysia|Selangor|Macedonia|[A-Z]{2}\s*\d{5}(?:-\d{4})?))/i;
const WEBSITE_PATTERN = /(?:https?:\/\/|www\.)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s,;]*)?/gi;
const WEBSITE_TEST_PATTERN = /(?:https?:\/\/|www\.)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s,;]*)?/i;
const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi;
const EMAIL_TEST_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i;
const WECHAT_PATTERN = /(?:微信(?:号)?|WeChat|VX|WX)\s*[:：]?\s*([a-zA-Z0-9_-]{5,32})/i;
const WHATSAPP_PATTERN = /(?:WhatsApp|WA)\s*[:：]?\s*(\+?\d[\d\s()-]{6,20}\d)/i;
const WHATSAPP_LINK_PATTERN = /wa\.me\/(\d{7,15})/i;
const SOCIAL_URL_PATTERN = /https?:\/\/(?:[\w-]+\.)?(?:linkedin\.com|instagram\.com|facebook\.com|fb\.com|twitter\.com|x\.com|youtube\.com|tiktok\.com|line\.me)\/[^\s,;)]+/gi;
const SOCIAL_LABEL_PATTERN = /(?:LinkedIn|Instagram|Facebook|Twitter|X|Line|Skype|YouTube|TikTok)\s*[:：]\s*([^\s,;]+)/gi;
const TELEGRAM_PATTERN = /(?:Telegram|TG|电报)\s*[:：]?\s*@?([a-zA-Z0-9_]{4,32})/i;

function normalizeFullWidthPunct(str) {
  return String(str || '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/：/g, ':')
    .replace(/；/g, ';')
    .replace(/－/g, '-');
}

function normalizePhone(raw) {
  return raw.replace(/\s+/g, ' ').trim();
}

function extractPhones(text) {
  const candidates = [];
  // Labeled phones or international / Chinese mobile / landline numbers
  const regex = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,4}\)?[\s-]?)?\d{3,4}[\s-]?\d{4}(?:[\s-]?\d{2,4})?/g;
  const lines = normalizeFullWidthPunct(text).split(/\r?\n/);

  for (const line of lines) {
    // Skip lines that look mostly like addresses or postal codes unless labeled
    const isPhoneLabeled = /(?:手机|电话|座机|传真|Tel|Mobile|Phone|Mob|Cell|Direct|Dir|Office|Off|Fax|WhatsApp|WA|M:|T:)/i.test(line);
    const cleanedLine = line.replace(EMAIL_PATTERN, ' ').replace(WEBSITE_PATTERN, ' ');
    const matches = cleanedLine.match(regex) || [];
    for (const m of matches) {
      const digits = m.replace(/[^\d]/g, '');
      // Valid phone numbers typically have 7 to 15 digits
      if (digits.length >= 7 && digits.length <= 15) {
        // Avoid matching years/dates like 2026-11-27 or 20261127
        if (/^(19|20)\d{2}[-/.]?\d{2}[-/.]?\d{2}$/.test(m.trim())) continue;
        // Avoid postal codes (6 digits already excluded) or pure building numbers unless labeled
        if (!isPhoneLabeled && digits.length < 8) continue;
        // Prefer excluding fax if clearly labeled as Fax only
        if (/(?:传真|Fax)\s*[:：(]?/i.test(line) && !/(?:Tel|Phone|Mobile|Direct|Office|电话|手机)/i.test(line)) {
          continue;
        }
        candidates.push(normalizePhone(m));
      }
    }
  }

  const seen = new Set();
  const unique = [];
  for (const p of candidates) {
    const key = p.replace(/[^\d]/g, '');
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(p);
    }
  }
  return unique;
}

function stripLabelPrefix(line, labelsRegex) {
  return line.replace(labelsRegex, '').trim();
}

export function parseBusinessCardText(ocrResult) {
  const rawText = typeof ocrResult === 'string' ? ocrResult : ocrResult?.text || '';
  const ocrLines = Array.isArray(ocrResult?.lines) ? ocrResult.lines : [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const result = {
    name: '',
    company: '',
    title: '',
    phone: '',
    email: '',
    wechat: '',
    whatsapp: '',
    social_media: '',
    telegram_username: '',
    website: '',
    address: '',
    tags: '',
    notes: '',
    raw_ocr_text: rawText,
  };

  if (!lines.length) return result;

  // 1. Emails
  const emails = rawText.match(EMAIL_PATTERN) || [];
  if (emails.length) {
    result.email = [...new Set(emails.map((e) => e.toLowerCase()))].join(', ');
  }

  // 2. Websites (avoid matching email domain parts or social media profile URLs)
  const textWithoutEmails = rawText.replace(EMAIL_PATTERN, ' ');
  const textWithoutEmailsOrSocial = textWithoutEmails.replace(SOCIAL_URL_PATTERN, ' ');
  const websites = textWithoutEmailsOrSocial.match(WEBSITE_PATTERN) || [];
  if (websites.length) {
    result.website = [...new Set(websites)].slice(0, 2).join(', ');
  }

  // 3. Phones
  const phones = extractPhones(rawText);
  if (phones.length) {
    result.phone = phones.slice(0, 3).join(' / ');
  }

  // 4. WeChat, WhatsApp, Social Media & Telegram
  const wechatMatch = rawText.match(WECHAT_PATTERN);
  if (wechatMatch) {
    result.wechat = wechatMatch[1].trim();
  }

  const waMatch = rawText.match(WHATSAPP_PATTERN);
  if (waMatch) {
    result.whatsapp = normalizePhone(waMatch[1]);
  } else {
    const waLink = rawText.match(WHATSAPP_LINK_PATTERN);
    if (waLink) result.whatsapp = `+${waLink[1]}`;
  }

  const socialItems = new Set();
  for (const m of rawText.match(SOCIAL_URL_PATTERN) || []) {
    socialItems.add(m.trim());
  }
  let smMatch;
  while ((smMatch = SOCIAL_LABEL_PATTERN.exec(rawText)) !== null) {
    socialItems.add(smMatch[0].trim());
  }
  if (socialItems.size) {
    result.social_media = Array.from(socialItems).join(', ');
  }

  const tgMatch = rawText.match(TELEGRAM_PATTERN);
  if (tgMatch) {
    result.telegram_username = tgMatch[1].replace(/^@+/, '').trim();
  } else {
    // Check standalone @handle (exclude emails)
    const handleMatch = textWithoutEmails.match(/(?:^|\s)@([a-zA-Z][a-zA-Z0-9_]{3,31})(?:\s|$)/);
    if (handleMatch) {
      result.telegram_username = handleMatch[1].trim();
    }
  }

  // 5. Line-by-line semantic extraction for Address, Company, Title, Name
  const consumed = new Set();

  // Explicit labeled lines first
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:姓名|Name)\s*[:：]/i.test(line) && !result.name) {
      result.name = stripLabelPrefix(line, /^(?:姓名|Name)\s*[:：]\s*/i);
      consumed.add(i);
    } else if (/^(?:公司|单位|Company|Org)\s*[:：]/i.test(line) && !result.company) {
      result.company = stripLabelPrefix(line, /^(?:公司|单位|Company|Org)\s*[:：]\s*/i);
      consumed.add(i);
    } else if (/^(?:职位|职务|头衔|Title|Position|Role)\s*[:：]/i.test(line) && !result.title) {
      result.title = stripLabelPrefix(line, /^(?:职位|职务|头衔|Title|Position|Role)\s*[:：]\s*/i);
      consumed.add(i);
    } else if (/^(?:地址|办公地址|Add(?:ress)?)\s*[:：]/i.test(line)) {
      const addr = stripLabelPrefix(line, /^(?:地址|办公地址|Add(?:ress)?)\s*[:：]\s*/i);
      result.address = result.address ? `${result.address} ${addr}` : addr;
      consumed.add(i);
    }
  }

  // Unlabeled address lines
  for (let i = 0; i < lines.length; i++) {
    if (consumed.has(i)) continue;
    const line = lines[i];
    const isParkAddress = /(?:Industrial\s*Park|Business\s*Park|Tech(?:no)?\s*Park|Science\s*Park)/i.test(line);
    if (ADDRESS_PATTERN.test(line) && !EMAIL_TEST_PATTERN.test(line) && (isParkAddress || !COMPANY_PATTERN.test(line))) {
      result.address = result.address ? `${result.address} ${line}` : line;
      consumed.add(i);
    }
  }

  // Company lines
  if (!result.company) {
    for (let i = 0; i < lines.length; i++) {
      if (consumed.has(i)) continue;
      const line = lines[i];
      if (COMPANY_PATTERN.test(line) && !EMAIL_TEST_PATTERN.test(line)) {
        result.company = line;
        consumed.add(i);
        break;
      }
    }
  }

  // Title lines
  let titleIdx = -1;
  if (!result.title) {
    for (let i = 0; i < lines.length; i++) {
      if (consumed.has(i)) continue;
      const line = lines[i];
      if (TITLE_PATTERN.test(line) && line.length <= 60 && !EMAIL_TEST_PATTERN.test(line)) {
        result.title = line;
        titleIdx = i;
        consumed.add(i);
        break;
      }
    }
  }

  // Precompute host domain stems (after @ in emails, or hostname in website) so company logos like "BrassCraft" or "ARABAIT" aren't mistaken for person names
  const domainParts = [];
  for (const w of result.website.split(',')) {
    const host = w.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0];
    if (host) domainParts.push(host.split('.')[0]);
  }
  for (const e of result.email.split(',')) {
    const atIdx = e.indexOf('@');
    if (atIdx !== -1) domainParts.push(e.slice(atIdx + 1).trim().split('.')[0]);
  }
  const domainTokens = domainParts
    .map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((t) => t.length >= 4 && !['gmail', 'hotmail', 'outlook', 'yahoo', 'icloud', 'mail'].includes(t));

  // Name heuristics: look at remaining lines, preferring larger bounding box height or Chinese 2-4 char names or English 2-3 word capitalized names
  if (!result.name) {
    const lineHeights = new Map();
    for (const item of ocrLines) {
      if (item?.text && item?.box?.h) {
        lineHeights.set(item.text.trim(), item.box.h);
      }
    }

    const candidates = [];
    for (let i = 0; i < lines.length; i++) {
      if (consumed.has(i)) continue;
      const line = lines[i];
      const normLine = normalizeFullWidthPunct(line);
      if (
        EMAIL_TEST_PATTERN.test(normLine) ||
        WEBSITE_TEST_PATTERN.test(normLine) ||
        WECHAT_PATTERN.test(normLine) ||
        TELEGRAM_PATTERN.test(normLine) ||
        /(?:手机|电话|座机|传真|微信|地址)/.test(normLine) ||
        /\b(?:Tel|Mobile|Phone|Mob|Cell|Direct|Dir|Office|Fax|E-?mail|Mail|Web|Website|WhatsApp|WA|QQ)\b/i.test(normLine)
      ) {
        continue;
      }
      // Skip pure numbers or phone-like lines
      const digitRatio = (normLine.match(/\d/g) || []).length / Math.max(normLine.length, 1);
      if (digitRatio > 0.3) continue;

      let score = 0;
      const clean = normLine.replace(/[|·•©]/g, ' ').trim();
      const lowerClean = clean.toLowerCase().replace(/[^a-z0-9]/g, '');
      // Penalize single-word brand logos that match the company domain stem
      const matchesDomainBrand =
        !/\s/.test(clean) &&
        lowerClean.length >= 4 &&
        domainTokens.some((tok) => tok.includes(lowerClean) || lowerClean.includes(tok));
      if (matchesDomainBrand) continue;

      // Chinese name: 2-4 CJK chars
      if (/^[\u4e00-\u9fa5]{2,4}$/.test(clean)) score += 50;
      // Chinese name + English name e.g. "张三 Zhang San" or "李明 (Ming Li)"
      else if (/^[\u4e00-\u9fa5]{2,4}\s+[A-Za-z .()]{2,25}$/.test(clean)) score += 45;
      // English name: 2-3 capitalized words (including ALL CAPS like MELANIE HANAWAY)
      else if (/^[A-Z][a-zA-Z'-]+(?:\s+[A-Z]\.?)?(?:\s+[A-Z][a-zA-Z'-]+){1,2}$/.test(clean)) score += 40;
      // Short text in top half
      else if (clean.length >= 2 && clean.length <= 24) score += 15;

      // Boost candidate directly adjacent to detected job title
      if (titleIdx >= 0 && Math.abs(i - titleIdx) <= 2) {
        score += 18;
      }
      // Boost by font box height if available
      const boxH = lineHeights.get(line) || 0;
      score += boxH * 200;
      // Slight boost for earlier lines
      score += Math.max(0, 10 - i * 1.5);

      if (score > 15) {
        candidates.push({ line: clean, score, idx: i });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length) {
      result.name = candidates[0].line;
    }
  }

  result.country = detectCountry(result);
  return result;
}

function parseAIJson(raw) {
  const cleaned = String(raw || '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned || '{}');
}

async function callChatCompletionsAPI({ baseUrl, apiKey, model, messages, providerLabel }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages,
    }),
  });
  if (!resp.ok) {
    throw new Error(`${providerLabel} API HTTP ${resp.status}`);
  }
  const json = await resp.json();
  const raw = json?.choices?.[0]?.message?.content || '{}';
  return parseAIJson(raw);
}

export async function enhanceWithAI({ imagePath, ocrText, settings }) {
  const provider = settings?.ai_provider || 'none';
  const apiKey = settings?.ai_api_key || '';
  if (!apiKey || provider === 'none') {
    return null;
  }

  const prompt = `Extract structured contact / customer details from this business card or photo.
Fix obvious OCR recognition typos when confident (e.g., missing spaces between words, "e" misread for "@" before common email domains, split/garbled company or job titles).
Return ONLY valid JSON with these exact string keys (use "" if unknown):
{
  "name": "",
  "company": "",
  "title": "",
  "phone": "",
  "email": "",
  "wechat": "",
  "whatsapp": "",
  "social_media": "",
  "telegram_username": "",
  "website": "",
  "address": "",
  "tags": "",
  "notes": ""
}
Note: For telegram_username, omit the leading @. If multiple phones exist, join with " / ".
OCR text reference:
${ocrText || '(none)'}`;

  if (provider === 'deepseek') {
    if (!String(ocrText || '').trim()) {
      return null;
    }
    const model = settings?.ai_model || 'deepseek-chat';
    const baseUrl = settings?.ai_base_url || 'https://api.deepseek.com/v1';
    return callChatCompletionsAPI({
      baseUrl,
      apiKey,
      model,
      providerLabel: 'DeepSeek',
      messages: [
        {
          role: 'system',
          content: 'You are a precise business card parser and OCR proofreader. Output valid JSON only.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
    });
  }

  const ext = path.extname(imagePath).toLowerCase();
  const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const imageBase64 = fs.readFileSync(imagePath).toString('base64');

  if (provider === 'gemini') {
    const model = settings?.ai_model || 'gemini-2.5-flash';
    const baseUrl = (settings?.ai_base_url || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: imageBase64 } },
            ],
          },
        ],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    });
    if (!resp.ok) {
      throw new Error(`Gemini API HTTP ${resp.status}`);
    }
    const json = await resp.json();
    const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    return parseAIJson(raw);
  }

  if (provider === 'openai') {
    const model = settings?.ai_model || 'gpt-4o-mini';
    const baseUrl = settings?.ai_base_url || 'https://api.openai.com/v1';
    return callChatCompletionsAPI({
      baseUrl,
      apiKey,
      model,
      providerLabel: 'OpenAI',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${imageBase64}` },
            },
          ],
        },
      ],
    });
  }

  return null;
}

export async function extractCustomerFromImage({ imagePath, visionBinaryPath, settings }) {
  let ocrResult = { text: '', lines: [], engine: 'none' };
  try {
    ocrResult = await runVisionOCR(imagePath, visionBinaryPath);
  } catch (err) {
    ocrResult = { text: '', lines: [], engine: 'error', error: err.message };
  }

  const parsed = parseBusinessCardText(ocrResult);

  if (settings?.ai_provider && settings.ai_provider !== 'none' && settings?.ai_api_key) {
    try {
      const aiFields = await enhanceWithAI({ imagePath, ocrText: ocrResult.text, settings });
      if (aiFields && typeof aiFields === 'object') {
        for (const key of Object.keys(parsed)) {
          if (key === 'raw_ocr_text') continue;
          if (aiFields[key]) {
            parsed[key] = String(aiFields[key]).trim();
          }
        }
        parsed.ocr_engine = `${ocrResult.engine}+${settings.ai_provider}`;
        if (!parsed.country) parsed.country = detectCountry(parsed);
        return parsed;
      }
    } catch (err) {
      parsed.ai_warning = err.message;
    }
  }

  if (!parsed.country) parsed.country = detectCountry(parsed);
  parsed.ocr_engine = ocrResult.engine;
  return parsed;
}
