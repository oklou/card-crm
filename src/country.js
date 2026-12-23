const PHONE_PREFIX_COUNTRIES = [
  ['+966', '沙特阿拉伯'],
  ['+971', '阿联酋'],
  ['+974', '卡塔尔'],
  ['+965', '科威特'],
  ['+968', '阿曼'],
  ['+973', '巴林'],
  ['+962', '约旦'],
  ['+961', '黎巴嫩'],
  ['+964', '伊拉克'],
  ['+972', '以色列'],
  ['+852', '中国香港'],
  ['+853', '中国澳门'],
  ['+886', '中国台湾'],
  ['+86', '中国'],
  ['+81', '日本'],
  ['+82', '韩国'],
  ['+65', '新加坡'],
  ['+60', '马来西亚'],
  ['+66', '泰国'],
  ['+84', '越南'],
  ['+62', '印度尼西亚'],
  ['+63', '菲律宾'],
  ['+91', '印度'],
  ['+92', '巴基斯坦'],
  ['+44', '英国'],
  ['+49', '德国'],
  ['+33', '法国'],
  ['+39', '意大利'],
  ['+34', '西班牙'],
  ['+31', '荷兰'],
  ['+41', '瑞士'],
  ['+46', '瑞典'],
  ['+47', '挪威'],
  ['+45', '丹麦'],
  ['+48', '波兰'],
  ['+32', '比利时'],
  ['+43', '奥地利'],
  ['+351', '葡萄牙'],
  ['+353', '爱尔兰'],
  ['+30', '希腊'],
  ['+61', '澳大利亚'],
  ['+64', '新西兰'],
  ['+90', '土耳其'],
  ['+20', '埃及'],
  ['+27', '南非'],
  ['+234', '尼日利亚'],
  ['+254', '肯尼亚'],
  ['+55', '巴西'],
  ['+52', '墨西哥'],
  ['+54', '阿根廷'],
  ['+56', '智利'],
  ['+57', '哥伦比亚'],
  ['+7', '俄罗斯'],
  ['+1', '美国'],
];

const CCTLD_COUNTRIES = {
  sa: '沙特阿拉伯',
  ae: '阿联酋',
  qa: '卡塔尔',
  kw: '科威特',
  om: '阿曼',
  bh: '巴林',
  jo: '约旦',
  lb: '黎巴嫩',
  iq: '伊拉克',
  il: '以色列',
  cn: '中国',
  hk: '中国香港',
  mo: '中国澳门',
  tw: '中国台湾',
  jp: '日本',
  kr: '韩国',
  sg: '新加坡',
  my: '马来西亚',
  th: '泰国',
  vn: '越南',
  id: '印度尼西亚',
  ph: '菲律宾',
  in: '印度',
  pk: '巴基斯坦',
  uk: '英国',
  de: '德国',
  fr: '法国',
  it: '意大利',
  es: '西班牙',
  nl: '荷兰',
  ch: '瑞士',
  se: '瑞典',
  no: '挪威',
  dk: '丹麦',
  pl: '波兰',
  be: '比利时',
  at: '奥地利',
  pt: '葡萄牙',
  ie: '爱尔兰',
  gr: '希腊',
  au: '澳大利亚',
  nz: '新西兰',
  ca: '加拿大',
  us: '美国',
  ru: '俄罗斯',
  tr: '土耳其',
  eg: '埃及',
  za: '南非',
  ng: '尼日利亚',
  ke: '肯尼亚',
  br: '巴西',
  mx: '墨西哥',
  ar: '阿根廷',
  cl: '智利',
  co: '哥伦比亚',
};

const ADDRESS_KEYWORDS = [
  [/沙特|Saudi|Riyadh|利雅得|Jeddah|吉达|Dammam|达曼/i, '沙特阿拉伯'],
  [/阿联酋|UAE|Dubai|迪拜|Abu Dhabi|阿布扎比|Sharjah|沙迦/i, '阿联酋'],
  [/卡塔尔|Qatar|Doha|多哈/i, '卡塔尔'],
  [/科威特|Kuwait/i, '科威特'],
  [/阿曼|Oman|Muscat/i, '阿曼'],
  [/巴林|Bahrain|Manama/i, '巴林'],
  [/中国香港|Hong Kong/i, '中国香港'],
  [/中国台湾|Taiwan|Taipei/i, '中国台湾'],
  [/中国|China|北京|上海|深圳|广州|杭州|苏州|宁波|温州|成都|重庆|Beijing|Shanghai|Shenzhen|Guangzhou/i, '中国'],
  [/美国|USA|United States|Texas|TX\s+\d{5}|California|CA\s+\d{5}|New York|NY\s+\d{5}|Dallas|Houston|Los Angeles/i, '美国'],
  [/加拿大|Canada|Toronto|Vancouver|Montreal/i, '加拿大'],
  [/英国|United Kingdom|UK|London|Manchester/i, '英国'],
  [/德国|Germany|Deutschland|Berlin|Munich|Frankfurt/i, '德国'],
  [/法国|France|Paris/i, '法国'],
  [/日本|Japan|Tokyo|Osaka/i, '日本'],
  [/韩国|Korea|Seoul|Busan/i, '韩国'],
  [/新加坡|Singapore/i, '新加坡'],
  [/澳大利亚|Australia|Sydney|Melbourne/i, '澳大利亚'],
  [/印度|India|Mumbai|Delhi|Bangalore/i, '印度'],
];

const CANADIAN_AREA_CODES = new Set([
  '204', '226', '236', '249', '250', '289', '306', '343', '365', '403',
  '416', '418', '431', '437', '438', '450', '506', '514', '519', '548',
  '579', '581', '587', '604', '613', '639', '647', '705', '709', '778',
  '780', '782', '807', '819', '825', '867', '873', '902', '905',
]);

export function extractWebsiteDomain(website) {
  const first = String(website || '').split(/[,，\s]+/).find(Boolean);
  if (!first) return '';
  const withProto = /^https?:\/\//i.test(first) ? first : `https://${first}`;
  try {
    const u = new URL(withProto);
    return u.hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return first.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase();
  }
}

export function detectCountryFromPhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';

  // Split multi-phone entries separated by / or ,
  const parts = raw.split(/[\/,，;]+/).map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const normalized = part.replace(/^00/, '+').replace(/[\s()-]/g, '');
    for (const [prefix, country] of PHONE_PREFIX_COUNTRIES) {
      if (normalized.startsWith(prefix)) {
        if (prefix === '+1') {
          const area = normalized.slice(2, 5);
          if (CANADIAN_AREA_CODES.has(area)) return '加拿大';
        }
        return country;
      }
    }
    // Unprefixed Chinese 11-digit mobile number (e.g. 13800138000)
    if (/^1[3-9]\d{9}$/.test(normalized)) {
      return '中国';
    }
    // Unprefixed 10-digit North American format like 214-324-9311
    if (/^[2-9]\d{2}-[2-9]\d{2}-\d{4}$/.test(part) || /^\([2-9]\d{2}\)\s*[2-9]\d{2}-\d{4}$/.test(part)) {
      const digits = normalized.replace(/[^\d]/g, '');
      const area = digits.slice(0, 3);
      return CANADIAN_AREA_CODES.has(area) ? '加拿大' : '美国';
    }
  }
  return '';
}

export function detectCountryFromWebsite(website, email = '') {
  const candidates = [];
  if (website) {
    const dom = extractWebsiteDomain(website);
    if (dom) candidates.push(dom);
  }
  if (email) {
    const emailMatches = String(email).match(/@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g) || [];
    for (const m of emailMatches) {
      candidates.push(m.slice(1).toLowerCase());
    }
  }

  for (const host of candidates) {
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) continue;
    const tld = parts[parts.length - 1];
    // Handle .co.uk, .com.sa, .com.cn, .com.au etc.
    if (CCTLD_COUNTRIES[tld]) {
      // Avoid generic .co misidentification (like .co domains when not .com.co)
      if (tld === 'co' && parts.length === 2) continue;
      return CCTLD_COUNTRIES[tld];
    }
  }
  return '';
}

export function detectCountry({ phone = '', website = '', email = '', address = '', tags = '' } = {}) {
  const byPhone = detectCountryFromPhone(phone);
  if (byPhone) return byPhone;

  const byWeb = detectCountryFromWebsite(website, email);
  if (byWeb) return byWeb;

  const text = `${address || ''} ${tags || ''}`;
  for (const [pattern, country] of ADDRESS_KEYWORDS) {
    if (pattern.test(text)) return country;
  }
  return '';
}
