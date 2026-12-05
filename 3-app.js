/*!
 * Multi-expert Q&A — router + five specialists + aggregator, all client-side.
 * Every specialist fetches from its own public, CORS-enabled source.
 * No API key, no backend, no build step. When nothing is grounded we say so instead of guessing.
 */
(function (global, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document !== 'undefined') api.init();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

/* ============================== text helpers ============================== */
const ARABIC = /[\u0600-\u06FF]/;
const isAr = s => ARABIC.test(String(s || ''));
const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

function asciiDigits(s) {
  return String(s || '').replace(/[\u0660-\u0669\u06F0-\u06F9]/g, c => {
    const base = c >= '\u06F0' ? 0x06F0 : 0x0660;
    return String(c.charCodeAt(0) - base);
  });
}
function normAr(s) {
  return String(s || '')
    .replace(TASHKEEL, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}
function stripPrefix(w) {
  if (w.length > 4 && /^(وال|بال|كال|فال)/.test(w)) return w.slice(3);
  if (w.length > 4 && w.startsWith('لل')) return w.slice(2);
  if (w.length > 3 && w.startsWith('ال')) return w.slice(2);
  if (w.length > 3 && /^[وبلكف]/.test(w)) return w.slice(1);
  return w;
}
function plain(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
function detashkeel(s) {
  return String(s || '').replace(TASHKEEL, '').replace(/\s+/g, ' ');
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function dedupe(list) {
  const seen = new Set(), out = [];
  for (const x of list) {
    const k = String(x).toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(x); }
  }
  return out;
}
const fmt = n => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n);
const fmtRate = r => {
  const v = Number(r);
  const digits = v < 0.01 ? 6 : v < 1 ? 4 : 3;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(v);
};
function splitSentences(text) {
  const out = String(text).match(/[^.!?؟\n]+[.!?؟]+[\s]*|[^.!?؟\n]+$/g);
  return (out || [text]).map(s => s.trim()).filter(Boolean);
}

/* ============================== fetching ============================== */
async function getJSON(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 14000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, mode: 'cors', credentials: 'omit' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ============================== router ============================== */
const EN_STOP = new Set(('who what whats when where which why how is are was were the a an of in on at to for ' +
  'did does do has have had by from with about tell me please and or also any there it its i this that be been ' +
  'as into than then so we you your explain define give show').split(' '));

const AR_STOP = new Set(('من ما ماذا متى امتى اين فين ليه لماذا كيف ازاي مين هل عن علي في الي مع هذا هذه ذلك ' +
  'التي الذي الذين هو هي هم كان كانت يكون عدد اذكر عرفني اشرح قولي حدثني اعطني كم كام اي ايه وش وايش ' +
  'اريد اريد اعرف معلومات عن').split(' ').map(normAr).flatMap(s => s.split(' ')));

const EN_OUT = ['best ', 'near me', 'should i', ' tomorrow', 'weather', 'write ', 'joke', 'recommend',
  ' my ', 'hello', 'will win', 'how do i', 'how to ', 'how can i', 'next world cup', 'recipe', 'price of a '];
const AR_OUT = ['افضل', 'احسن', 'اكتب', 'قصيده', 'نكته', 'طقس', 'هتمطر', 'ستمطر', 'تمطر', 'بكره', 'غدا',
  'انصحني', 'اقترح', 'رايك', 'سيفوز', 'هيكسب', 'القادم', 'وصفه', 'مين هيكسب'];
const EN_SPORTS = ['world cup', 'premier league', 'champions league', 'la liga', 'fifa', 'top scorer', 'football'];
const AR_SPORTS = ['كاس العالم', 'هداف', 'الدوري', 'كره القدم', 'دوري ابطال'];
const EN_RATE = ['rate', 'convert', 'exchange', 'how much is', 'worth in', 'value of'];
const AR_RATE = ['سعر', 'صرف', 'مقابل', 'تحويل', 'بكام', 'كام', 'يساوي', 'قيمه'];
const EN_SCIENCE = ['research', 'studies', 'study', 'clinical', 'trial', 'evidence', 'journal', 'pubmed',
  'meta-analysis', 'vaccine', 'vitamin'];
const AR_SCIENCE = ['ابحاث', 'بحث', 'دراس', 'تجارب سريريه', 'لقاح', 'فيتامين'];
const EN_QSTART = /^(also\s+)?(who|what|when|where|which|why|how|tell me about|explain|define|history of|capital of)/i;
const AR_QSTART = ['من', 'ما', 'ماذا', 'متي', 'امتي', 'ايه', 'اين', 'فين', 'ليه', 'لماذا', 'كيف', 'ازاي',
  'مين', 'هل', 'عرفني', 'اشرح', 'قولي', 'حدثني', 'اذكر'];
const AR_WIKI_WORDS = ['عاصمه', 'تاريخ', 'اخترع', 'اكتشف', 'مؤسس', 'مخترع', 'معلومات'];

const AR_OUT_N = AR_OUT.map(normAr);
const AR_SPORTS_N = AR_SPORTS.map(normAr);
const AR_RATE_N = AR_RATE.map(normAr);
const AR_SCIENCE_N = AR_SCIENCE.map(normAr);
const AR_QSTART_N = AR_QSTART.map(normAr);
const AR_WIKI_N = AR_WIKI_WORDS.map(normAr);

function enTokens(s) {
  return (plain(s).replace(/'s\b/g, '').match(/[a-z0-9]+/g) || []).filter(w => !EN_STOP.has(w) && w.length > 1);
}
function arTerms(s) {
  const out = [];
  for (const w of normAr(s).split(' ')) {
    if (!w || AR_STOP.has(w)) continue;
    const st = stripPrefix(w);
    if (!st || AR_STOP.has(st) || st.length < 2 || /^\d+$/.test(st)) continue;
    out.push(st);
  }
  return out;
}

function classifyClause(clause) {
  if (!clause) return null;
  if (isAr(clause)) {
    const n = ' ' + normAr(clause) + ' ';
    if (AR_OUT_N.some(w => n.includes(' ' + w))) return null;
    if (AR_SPORTS_N.some(w => n.includes(w))) return 'sports';
    if (indicatorFor(clause)) return 'worldbank';
    if (findCurrencies(clause).length >= 2 && AR_RATE_N.some(w => n.includes(w))) return 'currency';
    if (AR_SCIENCE_N.some(w => n.includes(w))) return 'science';
    const first = n.trim().split(' ')[0] || '';
    if (AR_QSTART_N.some(w => first === w || (w.length >= 3 && first.startsWith(w)))) return 'wikipedia';
    if (AR_WIKI_N.some(w => n.includes(w))) return 'wikipedia';
    return null;
  }
  const q = ' ' + plain(clause).replace(/[?.!,;:]/g, ' ') + ' ';
  if (EN_OUT.some(w => q.includes(w))) return null;
  if (EN_SPORTS.some(w => q.includes(w))) return 'sports';
  if (indicatorFor(clause)) return 'worldbank';
  if (findCurrencies(clause).length >= 2 && EN_RATE.some(w => q.includes(w))) return 'currency';
  if (EN_SCIENCE.some(w => q.includes(w))) return 'science';
  if (EN_QSTART.test(q.trim()) || /capital of|history of|invented/.test(q)) return 'wikipedia';
  return null;
}

function splitArabicWaw(text) {
  const words = text.split(' ');
  for (let i = 1; i < words.length; i++) {
    if (words[i].startsWith('و') && words[i].length > 3) {
      const left = words.slice(0, i).join(' ');
      const right = [words[i].slice(1), ...words.slice(i + 1)].join(' ');
      const a = classifyClause(left), b = classifyClause(right);
      if (a && b && a !== b) return [left, right];
    }
  }
  return [text];
}

function splitClauses(question) {
  let out = String(question).split(/\s+and\s+|[،,]\s*|\s+و\s+|\s+و(?=(?:مين|من|ما|ماذا|متى|امتى|فين|اين|كم|كام|كيف|ازاي|هل|ليه)(?:\s|$))/)
    .map(s => s.trim().replace(/^[،,.\s]+|[،,.\s]+$/g, '')).filter(Boolean);
  if (out.length === 1 && isAr(question)) out = splitArabicWaw(out[0]);
  return out.length ? out : [String(question)];
}

/* Returns {parts:[{name,text}], reason:'none'|'single'|'compound'} */
function routeQuestion(question) {
  const q = asciiDigits(String(question || '')).trim();
  const clauses = splitClauses(q);
  const parts = [], seen = new Set();
  for (const c of clauses) {
    const name = classifyClause(c);
    if (name && !seen.has(name)) { seen.add(name); parts.push({ name, text: clauses.length === 1 ? q : c }); }
  }
  const reason = !parts.length ? 'none' : parts.length === 1 ? 'single' : 'compound';
  return { parts, reason, clauses };
}

/* ============================== answer shape ============================== */
function miss(name, reason) { return { name, grounded: false, reason, text: '', source: '', links: [] }; }
function hit(name, text, source, links) { return { name, grounded: true, reason: '', text, source, links: links || [] }; }

/* ============================== 1) Wikipedia (ar + en) ============================== */
const WIKI_DISAMBIG = ['قد يشير إلى', 'قد تشير إلى', 'يمكن أن يشير', 'may refer to', 'can refer to'];

async function wikipediaAnswer(q) {
  const arabic = isAr(q);
  const api = arabic ? 'https://ar.wikipedia.org/w/api.php' : 'https://en.wikipedia.org/w/api.php';
  const words = arabic ? arTerms(q) : enTokens(q);
  if (!words.length) return miss('wikipedia', arabic ? 'لم أفهم موضوع السؤال.' : 'I could not find a topic in the question.');

  const search = await getJSON(api + '?action=query&list=search&format=json&origin=*&srlimit=6&srsearch=' +
    encodeURIComponent(words.join(' ')));
  const rankOf = new Map();
  ((search.query && search.query.search) || []).forEach((h, i) => {
    const k = h.title.toLowerCase();
    if (!rankOf.has(k)) rankOf.set(k, i);
  });
  const titles = ((search.query && search.query.search) || []).map(h => h.title);
  if (!arabic) {
    for (const m of String(q).matchAll(/\b[A-Z][\w-]*(?:\s+(?:of|al|the|de)\s+[A-Z][\w-]*|\s+[A-Z][\w-]*)*/g)) titles.push(m[0]);
  }
  titles.push(...words);
  const wanted = dedupe(titles).slice(0, 12);

  const page = await getJSON(api + '?action=query&prop=extracts&exintro=1&explaintext=1&exlimit=max&redirects=1' +
    '&format=json&origin=*&titles=' + encodeURIComponent(wanted.join('|')));
  const pages = Object.values((page.query && page.query.pages) || {});
  const stemOf = arabic ? (w => stripPrefix(w)) : (w => w.slice(0, 5));
  const SYN = arabic
    ? { 'مؤسس': ['مؤسس', 'أسس', 'تأسس', 'أسست', 'مؤسسين'], 'اخترع': ['اخترع', 'اختراع', 'مخترع', 'اخترعت'],
        'عاصمه': ['عاصمه', 'عاصمتها'], 'اكتشف': ['اكتشف', 'مكتشف', 'اكتشاف'], 'سكان': ['سكان', 'سكانها'],
        'مساحه': ['مساحه', 'مساحتها'], 'رئيس': ['رئيس', 'رئيسا', 'رؤساء'] }
    : { 'found': ['found', 'founder', 'founded', 'founding'], 'invent': ['invent', 'invented', 'inventor'],
        'capit': ['capit', 'capital'], 'discov': ['discov', 'discovered', 'discovery'],
        'popul': ['popul', 'population'] };
  const kw = new Set(words.map(stemOf));
  const concepts = [...kw].map(w => new Set((SYN[w] || [w]).map(stemOf)));
  const RANK_BONUS = [1.0, 0.7, 0.5, 0.35, 0.25, 0.15];
  let best = null;

  for (const p of pages) {
    const ext = p.extract || '';
    if (!ext || ext.length < 80) continue;
    if (WIKI_DISAMBIG.some(m => ext.slice(0, 320).includes(m))) continue;
    const titleTokens = arabic ? arTerms(p.title) : enTokens(p.title);
    const titleStems = new Set(titleTokens.map(stemOf));
    const matched = [...titleStems].filter(x => kw.has(x)).length;
    const tcov = titleStems.size ? matched / titleStems.size : 0;
    const mainStem = titleTokens.length ? stemOf(titleTokens[0]) : '';
    const subject = concepts.filter(c => c.has(mainStem));
    const sents = splitSentences(ext).slice(0, 14);
    const cover = s => {
      const st = new Set((arabic ? arTerms(s) : enTokens(s)).map(stemOf));
      let n = 0;
      for (const c of concepts) if (subject.includes(c) || [...c].some(x => st.has(x))) n++;
      return n / concepts.length;
    };
    const leadCov = sents.length ? cover(sents[0]) : 0;
    let top = { score: -1, i: 0, s: '' };
    sents.forEach((s, i) => {
      let cov = cover(s);
      if (!arabic && /^(when|how many|what year)/i.test(q) && /\d{3,4}/.test(s)) cov += 0.2;
      if (!arabic && /^who/i.test(q) && /\b[A-Z][a-z]+ [A-Z][a-z]+/.test(s)) cov += 0.2;
      if (cov - 0.01 * i > top.score) top = { score: cov - 0.01 * i, i, s };
    });
    const bestCov = Math.min(top.score + 0.01 * top.i, 1.2);
    if (!(bestCov >= 0.9 || (tcov >= 0.5 && bestCov >= 0.6))) continue;
    const hedged = /المستقبلي|مستقبلي|قيد الإنشاء|future|proposed|planned/i.test(sents.slice(0, 2).join(' '));
    const rank = rankOf.has(p.title.toLowerCase()) ? rankOf.get(p.title.toLowerCase()) : 8;
    const rankBonus = RANK_BONUS[rank] !== undefined ? RANK_BONUS[rank] : 0.05;
    const extra = Math.max(titleStems.size - matched, 0);
    const score = 3 * leadCov + 1.5 * bestCov + 2.5 * tcov + rankBonus - 0.5 * extra - (hedged ? 1.5 : 0);
    if (!best || score > best.score) best = { score, title: p.title, sents, top };
  }
  if (!best) return miss('wikipedia', arabic ? 'لم أجد صفحة تطابق السؤال بثقة كافية.' : 'No page matched the question closely enough.');

  const lead = best.sents[0] || '';
  const parts = [lead];
  if (best.top.s && best.top.s !== lead) parts.push(best.top.s);
  const text = detashkeel(best.title + ': ' + parts.join(' ')).slice(0, 700);
  const host = arabic ? 'ar' : 'en';
  const url = 'https://' + host + '.wikipedia.org/wiki/' + encodeURIComponent(best.title.replace(/ /g, '_'));
  return hit('wikipedia', text, url, [{ label: best.title + ' — Wikipedia', url }]);
}

/* ============================== 2) World Bank ============================== */
const WB_INDICATORS = [
  { code: 'SP.POP.TOTL', en: 'Population', ar: 'عدد السكان', unitEn: 'people', unitAr: 'نسمة',
    keys: ['population', 'how many people', 'inhabitants', 'people live', 'عدد سكان', 'سكان', 'تعداد'] },
  { code: 'NY.GDP.MKTP.CD', en: 'GDP', ar: 'الناتج المحلي الإجمالي', unitEn: 'US$', unitAr: 'دولار أمريكي',
    keys: ['gdp', 'economy size', 'الناتج المحلي'] },
  { code: 'SP.DYN.LE00.IN', en: 'Life expectancy at birth', ar: 'متوسط العمر المتوقع', unitEn: 'years', unitAr: 'سنة',
    keys: ['life expectancy', 'متوسط العمر', 'العمر المتوقع', 'متوسط عمر'] },
  { code: 'AG.SRF.TOTL.K2', en: 'Surface area', ar: 'المساحة', unitEn: 'sq. km', unitAr: 'كم مربع',
    keys: ['area of', 'surface area', 'square kilomet', 'how big', 'المساحه', 'مساحه', 'المساحة', 'مساحة'] }
];
const WB_COUNTRIES = [
  { iso: 'EGY', name: 'Egypt, Arab Rep.', ar: ['مصر'], en: ['egypt'] },
  { iso: 'SAU', name: 'Saudi Arabia', ar: ['السعوديه', 'السعودية'], en: ['saudi arabia'] },
  { iso: 'ARE', name: 'United Arab Emirates', ar: ['الامارات', 'الإمارات'], en: ['uae', 'united arab emirates', 'emirates'] },
  { iso: 'USA', name: 'United States', ar: ['امريكا', 'أمريكا', 'الولايات المتحده', 'الولايات المتحدة'], en: ['usa', 'us', 'america', 'united states'] },
  { iso: 'GBR', name: 'United Kingdom', ar: ['بريطانيا', 'المملكه المتحده', 'المملكة المتحدة', 'انجلترا'], en: ['uk', 'britain', 'england', 'united kingdom'] },
  { iso: 'FRA', name: 'France', ar: ['فرنسا'], en: ['france'] },
  { iso: 'DEU', name: 'Germany', ar: ['المانيا', 'ألمانيا'], en: ['germany'] },
  { iso: 'ITA', name: 'Italy', ar: ['ايطاليا', 'إيطاليا'], en: ['italy'] },
  { iso: 'ESP', name: 'Spain', ar: ['اسبانيا', 'إسبانيا'], en: ['spain'] },
  { iso: 'JPN', name: 'Japan', ar: ['اليابان', 'يابان'], en: ['japan'] },
  { iso: 'CHN', name: 'China', ar: ['الصين', 'صين'], en: ['china'] },
  { iso: 'IND', name: 'India', ar: ['الهند'], en: ['india'] },
  { iso: 'TUR', name: 'Turkiye', ar: ['تركيا'], en: ['turkey', 'turkiye'] },
  { iso: 'RUS', name: 'Russian Federation', ar: ['روسيا'], en: ['russia'] },
  { iso: 'BRA', name: 'Brazil', ar: ['البرازيل'], en: ['brazil'] },
  { iso: 'CAN', name: 'Canada', ar: ['كندا'], en: ['canada'] },
  { iso: 'AUS', name: 'Australia', ar: ['استراليا', 'أستراليا'], en: ['australia'] },
  { iso: 'DZA', name: 'Algeria', ar: ['الجزائر'], en: ['algeria'] },
  { iso: 'MAR', name: 'Morocco', ar: ['المغرب'], en: ['morocco'] },
  { iso: 'TUN', name: 'Tunisia', ar: ['تونس'], en: ['tunisia'] },
  { iso: 'LBY', name: 'Libya', ar: ['ليبيا'], en: ['libya'] },
  { iso: 'SDN', name: 'Sudan', ar: ['السودان'], en: ['sudan'] },
  { iso: 'JOR', name: 'Jordan', ar: ['الاردن', 'الأردن'], en: ['jordan'] },
  { iso: 'LBN', name: 'Lebanon', ar: ['لبنان'], en: ['lebanon'] },
  { iso: 'SYR', name: 'Syrian Arab Republic', ar: ['سوريا'], en: ['syria'] },
  { iso: 'IRQ', name: 'Iraq', ar: ['العراق'], en: ['iraq'] },
  { iso: 'KWT', name: 'Kuwait', ar: ['الكويت'], en: ['kuwait'] },
  { iso: 'QAT', name: 'Qatar', ar: ['قطر'], en: ['qatar'] },
  { iso: 'BHR', name: 'Bahrain', ar: ['البحرين'], en: ['bahrain'] },
  { iso: 'OMN', name: 'Oman', ar: ['عمان'], en: ['oman'] },
  { iso: 'YEM', name: 'Yemen, Rep.', ar: ['اليمن'], en: ['yemen'] },
  { iso: 'PSE', name: 'West Bank and Gaza', ar: ['فلسطين'], en: ['palestine'] },
  { iso: 'ETH', name: 'Ethiopia', ar: ['اثيوبيا', 'إثيوبيا'], en: ['ethiopia'] },
  { iso: 'NGA', name: 'Nigeria', ar: ['نيجيريا'], en: ['nigeria'] },
  { iso: 'ZAF', name: 'South Africa', ar: ['جنوب افريقيا', 'جنوب أفريقيا'], en: ['south africa'] },
  { iso: 'KEN', name: 'Kenya', ar: ['كينيا'], en: ['kenya'] },
  { iso: 'PAK', name: 'Pakistan', ar: ['باكستان'], en: ['pakistan'] },
  { iso: 'IDN', name: 'Indonesia', ar: ['اندونيسيا', 'إندونيسيا'], en: ['indonesia'] },
  { iso: 'MYS', name: 'Malaysia', ar: ['ماليزيا'], en: ['malaysia'] },
  { iso: 'KOR', name: 'Korea, Rep.', ar: ['كوريا الجنوبيه', 'كوريا الجنوبية'], en: ['south korea', 'korea'] },
  { iso: 'IRN', name: 'Iran, Islamic Rep.', ar: ['ايران', 'إيران'], en: ['iran'] },
  { iso: 'GRC', name: 'Greece', ar: ['اليونان'], en: ['greece'] },
  { iso: 'NLD', name: 'Netherlands', ar: ['هولندا'], en: ['netherlands', 'holland'] },
  { iso: 'SWE', name: 'Sweden', ar: ['السويد'], en: ['sweden'] },
  { iso: 'NOR', name: 'Norway', ar: ['النرويج'], en: ['norway'] },
  { iso: 'CHE', name: 'Switzerland', ar: ['سويسرا'], en: ['switzerland'] },
  { iso: 'POL', name: 'Poland', ar: ['بولندا'], en: ['poland'] },
  { iso: 'UKR', name: 'Ukraine', ar: ['اوكرانيا', 'أوكرانيا'], en: ['ukraine'] },
  { iso: 'ARG', name: 'Argentina', ar: ['الارجنتين', 'الأرجنتين'], en: ['argentina'] },
  { iso: 'MEX', name: 'Mexico', ar: ['المكسيك'], en: ['mexico'] },
  { iso: 'CHL', name: 'Chile', ar: ['تشيلي'], en: ['chile'] },
  { iso: 'COL', name: 'Colombia', ar: ['كولومبيا'], en: ['colombia'] },
  { iso: 'PER', name: 'Peru', ar: ['بيرو'], en: ['peru'] }
];
const WB_COUNTRIES_N = WB_COUNTRIES.map(c => ({ ...c, arN: c.ar.map(normAr), enN: c.en.map(x => plain(x)) }));

function indicatorFor(q) {
  const ql = plain(q), qn = normAr(q);
  return WB_INDICATORS.find(ind => ind.keys.some(k =>
    ARABIC.test(k) ? qn.includes(normAr(k)) : ql.includes(k))) || null;
}
function findCountry(q) {
  const raw = normAr(q);
  const stripped = raw.split(' ').map(stripPrefix).join(' ');
  const qn = ' ' + raw + ' ', qs = ' ' + stripped + ' ';
  const ql = ' ' + plain(q).replace(/[^a-z ]/g, ' ') + ' ';
  let best = null;
  for (const c of WB_COUNTRIES_N) {
    for (const a of c.arN) {
      const v = stripPrefix(a);
      if ((qn.includes(a) || qn.includes(v) || qs.includes(a) || qs.includes(v)) && (!best || a.length > best.len)) best = { c, len: a.length };
    }
    for (const e of c.enN) if (ql.includes(' ' + e + ' ') && (!best || e.length > best.len)) best = { c, len: e.length };
  }
  return best ? best.c : null;
}

async function worldbankAnswer(q) {
  const arabic = isAr(q);
  const ind = indicatorFor(q);
  if (!ind) return miss('worldbank', arabic ? 'المؤشر غير مدعوم (المدعوم: السكان، الناتج المحلي، العمر المتوقع، المساحة).'
    : 'Unsupported indicator (supported: population, GDP, life expectancy, area).');
  const country = findCountry(q);
  if (!country) return miss('worldbank', arabic ? 'لم أجد اسم دولة في السؤال.' : 'I could not find a country name in the question.');
  const year = (asciiDigits(q).match(/\b(19[6-9]\d|20[0-2]\d)\b/) || [])[1];
  const base = 'https://api.worldbank.org/v2/country/' + country.iso + '/indicator/' + ind.code + '?format=json';
  const data = await getJSON(year ? base + '&date=' + year : base + '&mrnev=1');
  const row = (data && data[1] && data[1][0]) || null;
  if (!row || row.value == null) {
    return miss('worldbank', arabic
      ? 'البنك الدولي لا يملك قيمة لـ«' + ind.ar + '» في ' + country.ar[0] + (year ? ' سنة ' + year : '') + '.'
      : 'The World Bank has no value for ' + ind.en + ' in ' + country.name + (year ? ' for ' + year : '') + '.');
  }
  const text = arabic
    ? ind.ar + ' في ' + country.ar[0] + ' عام ' + row.date + ': ' + fmt(row.value) + ' ' + ind.unitAr
    : ind.en + ' of ' + country.name + ' in ' + row.date + ': ' + fmt(row.value) + ' ' + ind.unitEn;
  const url = 'https://data.worldbank.org/indicator/' + ind.code + '?locations=' + country.iso;
  return hit('worldbank', text, url, [{ label: 'World Bank — ' + ind.en + ' (' + country.iso + ')', url }]);
}

/* ============================== 3) Currency (Frankfurter / ECB) ============================== */
const CURRENCIES = [
  { code: 'USD', ar: 'دولار أمريكي', keys: ['us dollar', 'dollar', 'dollars', 'usd', 'دولار', 'دولارات'] },
  { code: 'EUR', ar: 'يورو', keys: ['euro', 'euros', 'eur', 'يورو'] },
  { code: 'EGP', ar: 'جنيه مصري', keys: ['egyptian pound', 'egyptian pounds', 'egp', 'جنيه مصري', 'جنيه'] },
  { code: 'GBP', ar: 'جنيه إسترليني', keys: ['british pound', 'pound sterling', 'sterling', 'gbp', 'جنيه استرليني', 'استرليني'] },
  { code: 'SAR', ar: 'ريال سعودي', keys: ['saudi riyal', 'saudi riyals', 'sar', 'ريال سعودي', 'ريال'] },
  { code: 'AED', ar: 'درهم إماراتي', keys: ['uae dirham', 'dirham', 'aed', 'درهم'] },
  { code: 'KWD', ar: 'دينار كويتي', keys: ['kuwaiti dinar', 'kwd', 'دينار كويتي', 'دينار'] },
  { code: 'QAR', ar: 'ريال قطري', keys: ['qatari riyal', 'qar'] },
  { code: 'JPY', ar: 'ين ياباني', keys: ['yen', 'jpy', 'ين'] },
  { code: 'TRY', ar: 'ليرة تركية', keys: ['turkish lira', 'lira', 'try', 'ليره', 'ليرة'] },
  { code: 'CNY', ar: 'يوان صيني', keys: ['yuan', 'renminbi', 'cny', 'يوان'] },
  { code: 'INR', ar: 'روبية هندية', keys: ['rupee', 'rupees', 'inr', 'روبيه', 'روبية'] },
  { code: 'CHF', ar: 'فرنك سويسري', keys: ['swiss franc', 'franc', 'chf', 'فرنك'] },
  { code: 'CAD', ar: 'دولار كندي', keys: ['canadian dollar', 'cad', 'دولار كندي'] },
  { code: 'AUD', ar: 'دولار أسترالي', keys: ['australian dollar', 'aud', 'دولار استرالي'] }
];
function findCurrencies(text) {
  const arabic = isAr(text);
  const src = ' ' + (arabic ? normAr(text) : plain(text)) + ' ';
  const pairs = [];
  for (const c of CURRENCIES) for (const k of c.keys) pairs.push({ k: arabic ? normAr(k) : plain(k), code: c.code });
  pairs.sort((a, b) => b.k.length - a.k.length);
  let masked = src;
  const hits = [];
  for (const p of pairs) {
    const i = masked.indexOf(p.k);
    if (i < 0) continue;
    hits.push({ i, code: p.code });
    masked = masked.slice(0, i) + '#'.repeat(p.k.length) + masked.slice(i + p.k.length);
  }
  hits.sort((a, b) => a.i - b.i);
  return [...new Set(hits.map(h => h.code))];
}
const curName = (code, arabic) => {
  const c = CURRENCIES.find(x => x.code === code);
  return arabic ? (c ? c.ar : code) : code;
};

async function currencyAnswer(q) {
  const arabic = isAr(q);
  const cur = findCurrencies(q);
  if (cur.length < 2) return miss('currency', arabic ? 'أحتاج عملتين في السؤال (مثل الدولار والجنيه).'
    : 'I need two currencies in the question (e.g. USD and EUR).');
  const [base, quote] = cur;
  const dateM = asciiDigits(q).match(/\b(19|20)\d\d-\d\d-\d\d\b/);
  const when = dateM ? dateM[0] : 'latest';

  try {
    const d = await getJSON('https://api.frankfurter.dev/v1/' + when + '?base=' + base + '&symbols=' + quote);
    const rate = d && d.rates && d.rates[quote];
    if (rate != null) {
      const url = 'https://api.frankfurter.dev/v1/' + when + '?base=' + base + '&symbols=' + quote;
      const text = arabic
        ? '1 ' + curName(base, true) + ' = ' + fmtRate(rate) + ' ' + curName(quote, true) + ' (سعر البنك المركزي الأوروبي بتاريخ ' + d.date + ')'
        : '1 ' + base + ' = ' + fmtRate(rate) + ' ' + quote + ' (ECB reference rate, ' + d.date + ')';
      return hit('currency', text, url, [{ label: 'Frankfurter (ECB) — ' + base + '/' + quote, url }]);
    }
  } catch (e) { /* the ECB does not publish this pair; fall through to a market-rate source */ }

  try {
    const d = await getJSON('https://open.er-api.com/v6/latest/' + base);
    const rate = d && d.rates && d.rates[quote];
    if (d && d.result === 'success' && rate != null) {
      const day = (d.time_last_update_utc || '').slice(5, 16);
      const url = 'https://open.er-api.com/v6/latest/' + base;
      const text = arabic
        ? '1 ' + curName(base, true) + ' = ' + fmtRate(rate) + ' ' + curName(quote, true) + ' (سعر السوق من open.er-api.com، محدَّث ' + day + '؛ البنك المركزي الأوروبي لا ينشر ' + base + '/' + quote + ')'
        : '1 ' + base + ' = ' + fmtRate(rate) + ' ' + quote + ' (market rate from open.er-api.com, updated ' + day + '; the ECB does not publish ' + base + '/' + quote + ')';
      return hit('currency', text, url, [{ label: 'open.er-api.com — ' + base + '/' + quote, url }]);
    }
  } catch (e) { /* both sources failed */ }

  return miss('currency', arabic ? 'لا يوجد سعر متاح لهذا الزوج من المصدرين.' : 'No rate available for this pair from either source.');
}

/* ============================== 4) World Cup (openfootball) ============================== */
const wcUrl = y => 'https://raw.githubusercontent.com/openfootball/worldcup.json/master/' + y + '/worldcup.json';
const TEAM_AR = {
  'Spain': 'إسبانيا', 'Argentina': 'الأرجنتين', 'Brazil': 'البرازيل', 'France': 'فرنسا', 'Germany': 'ألمانيا',
  'Italy': 'إيطاليا', 'England': 'إنجلترا', 'Netherlands': 'هولندا', 'Portugal': 'البرتغال', 'Croatia': 'كرواتيا',
  'Morocco': 'المغرب', 'Egypt': 'مصر', 'Belgium': 'بلجيكا', 'Uruguay': 'أوروغواي', 'Mexico': 'المكسيك',
  'USA': 'الولايات المتحدة', 'Japan': 'اليابان', 'Korea Republic': 'كوريا الجنوبية', 'Saudi Arabia': 'السعودية',
  'Qatar': 'قطر', 'Senegal': 'السنغال', 'Nigeria': 'نيجيريا', 'Ghana': 'غانا', 'Cameroon': 'الكاميرون',
  'Switzerland': 'سويسرا', 'Poland': 'بولندا', 'Denmark': 'الدنمارك', 'Sweden': 'السويد', 'Serbia': 'صربيا',
  'Australia': 'أستراليا', 'Canada': 'كندا', 'Ecuador': 'الإكوادور', 'Colombia': 'كولومبيا', 'Chile': 'تشيلي',
  'Peru': 'بيرو', 'Turkey': 'تركيا', 'Iran': 'إيران', 'Tunisia': 'تونس', 'Algeria': 'الجزائر',
  'South Africa': 'جنوب أفريقيا', 'Paraguay': 'باراغواي', 'Costa Rica': 'كوستاريكا', 'Scotland': 'اسكتلندا',
  'Wales': 'ويلز', 'Republic of Ireland': 'أيرلندا', 'Norway': 'النرويج', 'Austria': 'النمسا',
  'Czech Republic': 'التشيك', 'Greece': 'اليونان', 'Ukraine': 'أوكرانيا', 'Russia': 'روسيا'
};
const teamName = (t, arabic) => (arabic ? (TEAM_AR[t] || t) : t);

function finalScore(m) {
  const sc = m.score || {};
  for (const k of ['et', 'ft']) if (sc[k]) return { goals: sc[k], pens: sc.p };
  return { goals: null, pens: null };
}

async function sportsAnswer(q) {
  const arabic = isAr(q);
  const probe = arabic ? normAr(q).replace(/كاس العالم/g, 'world cup') : plain(q);
  if (!probe.includes('world cup')) {
    return miss('sports', arabic ? 'أدعم كأس العالم فقط (لا يوجد مصدر مجاني بلا مفتاح للدوريات).'
      : 'World Cup only: no free, keyless source exists for league data.');
  }
  const yearM = asciiDigits(q).match(/\b(19[3-9]\d|20[0-2]\d)\b/);
  const year = yearM ? yearM[1] : '2026';
  let data;
  try {
    data = await getJSON(wcUrl(year));
  } catch (e) {
    return miss('sports', arabic ? 'لا توجد بيانات لكأس العالم ' + year + ' في المصدر.' : 'No World Cup ' + year + ' data in the source.');
  }
  const matches = (data && data.matches) || [];
  const src = wcUrl(year);
  if (!matches.length) return miss('sports', arabic ? 'ملف كأس العالم ' + year + ' فارغ.' : 'The ' + year + ' file is empty.');

  const goals = {};
  for (const m of matches) {
    for (const g of [...(m.goals1 || []), ...(m.goals2 || [])]) {
      if (g.owngoal) continue;
      goals[g.name] = (goals[g.name] || 0) + 1;
    }
  }
  for (const short of Object.keys(goals).filter(n => !n.includes(' '))) {
    const full = Object.keys(goals).find(n => n.includes(' ') && plain(n.split(' ').pop()) === plain(short));
    if (full) { goals[full] += goals[short]; delete goals[short]; }
  }

  if (/goals/.test(probe) || /اهداف/.test(probe)) {
    const asked = Object.keys(goals).find(n => plain(n).split(' ').some(t => t.length >= 4 && plain(q).includes(t)));
    if (asked) {
      const n = goals[asked];
      const text = arabic ? asked + ' سجّل ' + n + ' أهداف في كأس العالم ' + year + '.' : asked + ' scored ' + n + ' goals at World Cup ' + year + '.';
      return hit('sports', text, src, [{ label: 'openfootball — World Cup ' + year, url: src }]);
    }
  }

  const wantsScorer = /scorer|golden boot|most goals|هداف|الهداف/.test(probe);
  if (wantsScorer) {
    const top = Math.max(...Object.values(goals));
    const names = Object.keys(goals).filter(n => goals[n] === top);
    const text = arabic
      ? 'هداف كأس العالم ' + year + ': ' + names.join('، ') + ' (' + top + ' أهداف).'
      : 'Top scorer at World Cup ' + year + ': ' + names.join(', ') + ' (' + top + ' goals).';
    return hit('sports', text, src, [{ label: 'openfootball — World Cup ' + year, url: src }]);
  }

  const final = matches.find(m => m.round === 'Final');
  if (!final) return miss('sports', arabic ? 'لا توجد مباراة نهائية في بيانات ' + year + '.' : 'No final match in the ' + year + ' data.');
  const { goals: sc, pens } = finalScore(final);
  if (!sc) return miss('sports', arabic ? 'النهائي لم يُلعب بعد في البيانات.' : 'The final has no score in the data yet.');
  const t1 = teamName(final.team1, arabic), t2 = teamName(final.team2, arabic);
  const line = arabic
    ? 'نهائي كأس العالم ' + year + ': ' + t1 + ' ' + sc[0] + '-' + sc[1] + ' ' + t2 + (pens ? ' (' + pens[0] + '-' + pens[1] + ' بركلات الترجيح)' : '')
    : 'World Cup ' + year + ' final: ' + t1 + ' ' + sc[0] + '-' + sc[1] + ' ' + t2 + (pens ? ' (' + pens[0] + '-' + pens[1] + ' on penalties)' : '');
  const wantsScore = /(score|result|نتيج|نتيجه)/.test(probe) && /(final|نهائي|النهائي)/.test(probe);
  if (wantsScore) return hit('sports', line, src, [{ label: 'openfootball — World Cup ' + year, url: src }]);
  if (/won|win|winner|champion|champions|فاز|كسب|بطل|فوز|حقق/.test(probe)) {
    const [a, b] = pens || sc;
    const champ = a > b ? final.team1 : final.team2;
    const text = arabic ? 'بطل كأس العالم ' + year + ': ' + teamName(champ, true) + '. (' + line + ')'
      : 'Winner of World Cup ' + year + ': ' + champ + '. (' + line + ')';
    return hit('sports', text, src, [{ label: 'openfootball — World Cup ' + year, url: src }]);
  }
  return hit('sports', line, src, [{ label: 'openfootball — World Cup ' + year, url: src }]);
}

/* ============================== 5) Research (PubMed) ============================== */
const SCI_AR = {
  'فيتامين': 'vitamin', 'فيتامينات': 'vitamins', 'سكر': 'diabetes', 'السكري': 'diabetes', 'سكري': 'diabetes',
  'ضغط': 'blood pressure', 'سرطان': 'cancer', 'لقاح': 'vaccine', 'لقاحات': 'vaccines', 'بكتيريا': 'bacteria',
  'فيروس': 'virus', 'فيروسات': 'viruses', 'مناعه': 'immunity', 'مناعة': 'immunity', 'قلب': 'heart',
  'دماغ': 'brain', 'اكتئاب': 'depression', 'سمنه': 'obesity', 'سمنة': 'obesity', 'تدخين': 'smoking',
  'كوليسترول': 'cholesterol', 'انيميا': 'anemia', 'انيميا الدم': 'anemia', 'الزهايمر': 'alzheimer',
  'باركنسون': 'parkinson', 'كورونا': 'covid-19', 'انفلونزا': 'influenza', 'نوم': 'sleep',
  'تمارين': 'exercise', 'رياضه': 'exercise', 'غذاء': 'nutrition', 'تغذيه': 'nutrition', 'حمل': 'pregnancy',
  'اطفال': 'children', 'توحد': 'autism', 'سكري الحمل': 'gestational diabetes', 'الكبد': 'liver',
  'الكلى': 'kidney', 'عظام': 'bone', 'اسنان': 'dental', 'عين': 'eye', 'جلد': 'skin', 'حساسيه': 'allergy',
  'ربو': 'asthma', 'صداع': 'headache', 'مضاد حيوي': 'antibiotic', 'اوميجا 3': 'omega-3', 'حديد': 'iron',
  'كالسيوم': 'calcium', 'بروتين': 'protein', 'قهوه': 'coffee', 'شاي': 'tea', 'ملح': 'salt', 'سكر مضاف': 'added sugar',
  'فيتامين د': 'vitamin d', 'فيتامين سي': 'vitamin c', 'فيتامين ب12': 'vitamin b12', 'فيتامين ب': 'vitamin b',
  'اوميجا': 'omega-3', 'اوميغا': 'omega-3', 'الحديد': 'iron', 'المغنيسيوم': 'magnesium', 'الزنك': 'zinc',
  'الالياف': 'fiber', 'البروتين': 'protein', 'الكوليسترول': 'cholesterol', 'ضغط الدم': 'blood pressure'
};
const SCI_AR_N = Object.entries(SCI_AR).map(([k, v]) => [normAr(k), v]).sort((a, b) => b[0].length - a[0].length);
const SCI_STOP = new Set(('research studies study paper papers evidence recent say says according journal published ' +
  'results result trial trials literature scientific science there any about does what which who how are can cause ' +
  'causes new latest effects effect link links risk benefits benefit').split(' '));

async function scienceAnswer(q) {
  const arabic = isAr(q);
  let terms = [];
  if (arabic) {
    const n = normAr(q);
    for (const [k, v] of SCI_AR_N) if (n.includes(k)) terms.push(v);
    terms.push(...(plain(q).match(/[a-z][a-z-]{3,}/g) || []));
  } else {
    terms = enTokens(q).filter(w => !SCI_STOP.has(w));
  }
  const vit = String(q).match(/vitamin\s*([a-e]|b\s?12|d3)\b/i);
  if (vit) terms.unshift('vitamin ' + vit[1].replace(/\s/g, ''));
  terms = dedupe(terms);
  terms = terms.filter(x => !terms.some(y => y !== x && y.includes(x)));
  terms = terms.slice(0, 3);
  if (!terms.length) {
    return miss('science', arabic ? 'لم أستطع تحويل موضوع البحث إلى الإنجليزية، فلا أبحث عشوائياً.'
      : 'I could not turn the topic into a search term, so I will not guess.');
  }
  const term = terms.join(' ');
  const es = await getJSON('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json' +
    '&retmax=5&sort=relevance&term=' + encodeURIComponent(term));
  const ids = (es.esearchresult && es.esearchresult.idlist) || [];
  if (!ids.length) return miss('science', arabic ? 'لا توجد نتائج في PubMed عن «' + term + '».' : 'No PubMed results for "' + term + '".');
  const su = await getJSON('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=' + ids.join(','));
  const items = ids.map(id => (su.result && su.result[id]) || null).filter(x => x && x.title).slice(0, 3);
  if (!items.length) return miss('science', arabic ? 'تعذّر قراءة نتائج PubMed.' : 'Could not read the PubMed results.');
  const links = items.map(p => ({
    label: (p.title.length > 90 ? p.title.slice(0, 90) + '…' : p.title) + ' (' + (p.source || 'PubMed') + ', ' + (p.pubdate || '').slice(0, 4) + ')',
    url: 'https://pubmed.ncbi.nlm.nih.gov/' + p.uid + '/'
  }));
  const lines = items.map(p => '• ' + p.title.replace(/\.$/, '') + ' — ' + (p.source || '') + ', ' + (p.pubdate || '').slice(0, 4));
  const head = arabic
    ? 'أحدث نتائج PubMed عن «' + term + '» (عناوين أبحاث، وليست نصيحة طبية):'
    : 'Latest PubMed results for "' + term + '" (paper titles, not medical advice):';
  const url = 'https://pubmed.ncbi.nlm.nih.gov/?term=' + encodeURIComponent(term);
  return hit('science', head + '\n' + lines.join('\n'), url, links);
}

/* ============================== aggregator ============================== */
const SPECIALISTS = {
  wikipedia: wikipediaAnswer,
  worldbank: worldbankAnswer,
  currency: currencyAnswer,
  sports: sportsAnswer,
  science: scienceAnswer
};

async function ask(question) {
  const q = asciiDigits(String(question || '')).trim();
  const route = routeQuestion(q);
  const out = { question: q, parts: route.parts, reason: route.reason, answers: [], contributors: [], final: '', sources: [] };
  if (!route.parts.length) return out;
  out.answers = await Promise.all(route.parts.map(async p => {
    try {
      const a = await SPECIALISTS[p.name](p.text);
      a.name = p.name;
      return a;
    } catch (e) {
      const a = miss(p.name, (e && e.name === 'AbortError') ? 'timeout' : ((e && e.message) || 'network'));
      a.error = true;
      return a;
    }
  }));
  const good = out.answers.filter(a => a.grounded);
  out.contributors = [...new Set(good.map(a => a.name))];
  out.final = good.map(a => a.text).join('\n\n');
  const seen = new Set();
  for (const a of good) for (const l of (a.links.length ? a.links : a.source ? [{ label: a.source, url: a.source }] : [])) {
    if (!seen.has(l.url)) { seen.add(l.url); out.sources.push(l); }
  }
  return out;
}

/* ============================== UI ============================== */
const SPEC_LABEL = {
  wikipedia: { ar: 'معرفة عامة · ويكيبيديا', en: 'General knowledge · Wikipedia' },
  worldbank: { ar: 'إحصاءات الدول · البنك الدولي', en: 'Country stats · World Bank' },
  currency: { ar: 'أسعار الصرف · Frankfurter', en: 'Exchange rates · Frankfurter' },
  sports: { ar: 'كأس العالم · openfootball', en: 'World Cup · openfootball' },
  science: { ar: 'أبحاث · PubMed', en: 'Research · PubMed' }
};
const SRC_LIST = [
  { ar: 'ويكيبيديا العربية', en: 'Arabic Wikipedia', url: 'https://ar.wikipedia.org/' },
  { ar: 'Wikipedia (English)', en: 'Wikipedia (English)', url: 'https://en.wikipedia.org/' },
  { ar: 'البنك الدولي', en: 'World Bank', url: 'https://data.worldbank.org/' },
  { ar: 'Frankfurter (ECB)', en: 'Frankfurter (ECB)', url: 'https://frankfurter.dev/' },
  { ar: 'open.er-api.com', en: 'open.er-api.com', url: 'https://www.exchangerate-api.com/docs/free' },
  { ar: 'openfootball', en: 'openfootball', url: 'https://github.com/openfootball/worldcup.json' },
  { ar: 'PubMed', en: 'PubMed', url: 'https://pubmed.ncbi.nlm.nih.gov/' }
];
const STR = {
  ar: {
    brand: 'خبراء متعددون',
    title: 'اسأل سؤالاً، واحصل على إجابة موثقة',
    sub: 'موجّه يوزّع سؤالك على متخصصين، كل واحد يجلب من مصدره العام، ثم يدمجهم مجمّع في إجابة واحدة مع روابط المصادر. بلا مفاتيح، بلا خادم، بلا تخمين.',
    placeholder: 'اكتب سؤالك… مثال: كم عدد سكان مصر؟',
    ask: 'اسأل',
    qlabel: 'سؤالك',
    examples: ['كم عدد سكان مصر؟', 'من فاز بكأس العالم 2026؟', 'سعر الدولار مقابل الجنيه المصري',
      'ما هي عاصمة اليابان؟', 'أبحاث عن فيتامين د', 'كم يبلغ الناتج المحلي للسعودية؟'],
    flow: 'كيف يعمل: سؤالك ← <b>الموجّه</b> يختار المتخصصين ← <b>المتخصصون</b> يجلبون من مصادر عامة ← <b>المجمّع</b> يعرض إجابة واحدة مع الروابط.',
    working: 'جارٍ العمل…',
    routerChose: 'الموجّه اختار',
    answer: 'الإجابة',
    contributors: 'المتخصصون الذين ساهموا',
    sources: 'المصادر',
    trace: 'تفاصيل كل متخصص',
    grounded: 'موثّق',
    ungrounded: 'بلا مصدر',
    noRouteTitle: 'لا أستطيع الإجابة عن هذا بثقة',
    noRouteBody: 'لا يوجد متخصص ولا مصدر موثوق يغطي هذا السؤال، ولن أخمّن. جرّب: معلومة عامة، إحصاء دولة، سعر صرف، كأس العالم، أو بحث علمي.',
    noGroundTitle: 'لم أجد إجابة موثقة',
    noGroundBody: 'بحثت في مصادر المتخصصين ولم أجد ما يجيب عن سؤالك، فلا أخمّن. جرّب صياغة أوضح أو موضوعاً أقرب للمصادر.',
    errTitle: 'تعذّر الوصول إلى المصادر الآن',
    errBody: 'لم يستجب أي مصدر لهذا السؤال الآن (شبكة أو حد للطلبات). أعد المحاولة بعد قليل، أو جرّب سؤالاً في مجال آخر.',
    errReason: 'تعذّر الوصول إلى المصدر',
    srcTitle: 'المصادر التي تُستدعى مباشرة من متصفحك',
    fine: 'لا خادم ولا مفتاح API ولا خدمة مدفوعة: كل طلب يذهب من متصفحك إلى المصدر نفسه. اختُبر كل مصدر من المتصفح قبل النشر.',
    fine2: 'نتائج PubMed عناوين أبحاث وليست نصيحة طبية، وأسعار الصرف ليست نصيحة مالية.',
    reasons: { single: 'مجال واحد', compound: 'سؤال مركّب: أكثر من مجال', none: 'لا يطابق أي مجال' }
  },
  en: {
    brand: 'Multi-expert Q&A',
    title: 'Ask a question, get a sourced answer',
    sub: 'A router sends your question to specialists, each specialist fetches from its own public source, and an aggregator merges them into one answer with the source links. No keys, no server, no guessing.',
    placeholder: 'Type your question… e.g. What is the population of Egypt?',
    ask: 'Ask',
    qlabel: 'Your question',
    examples: ['What is the population of Egypt?', 'Who won the 2026 World Cup?',
      'USD to EGP exchange rate', 'What is the capital of Japan?', 'Research on vitamin D',
      'What is the GDP of Saudi Arabia?'],
    flow: 'How it works: your question → <b>router</b> picks specialists → <b>specialists</b> fetch public sources → <b>aggregator</b> returns one answer with links.',
    working: 'Working…',
    routerChose: 'Router picked',
    answer: 'Answer',
    contributors: 'Specialists that contributed',
    sources: 'Sources',
    trace: 'What each specialist did',
    grounded: 'grounded',
    ungrounded: 'no source',
    noRouteTitle: 'I cannot answer this with confidence',
    noRouteBody: 'No specialist and no grounded source covers this question, and I will not guess. Try: general knowledge, country statistics, exchange rates, the World Cup, or scientific research.',
    noGroundTitle: 'No grounded answer',
    noGroundBody: 'I searched the specialists\u2019 sources and found nothing that answers your question, so I will not guess. Try a clearer wording or a topic closer to these sources.',
    errTitle: 'The sources could not be reached',
    errBody: 'No source answered this question right now (network or rate limit). Try again in a moment, or ask something in another domain.',
    errReason: 'could not reach the source',
    srcTitle: 'Sources called straight from your browser',
    fine: 'No server, no API key, no paid service: every request goes from your browser to the source itself. Each source was tested from a browser before deploy.',
    fine2: 'PubMed results are paper titles, not medical advice. Exchange rates are not financial advice.',
    reasons: { single: 'single domain', compound: 'compound question: more than one domain', none: 'no domain matched' }
  }
};
let lang = 'ar';
let last = null;

const t = k => STR[lang][k];
const specLabel = n => (SPEC_LABEL[n] ? SPEC_LABEL[n][lang] : n);
const el = id => document.getElementById(id);

function applyStatic() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.title = t('brand') + ' — ' + t('title');
  el('brandName').textContent = t('brand');
  el('h1').textContent = t('title');
  el('sub').textContent = t('sub');
  el('q').placeholder = t('placeholder');
  el('qLabel').textContent = t('qlabel');
  el('ask').textContent = t('ask');
  el('flow').innerHTML = t('flow');
  el('srcTitle').textContent = t('srcTitle');
  el('fine').textContent = t('fine');
  el('fine2').textContent = t('fine2');
  el('srcList').innerHTML = SRC_LIST.map(s =>
    '<li><a href="' + s.url + '" target="_blank" rel="noopener">' + esc(s[lang]) + '</a></li>').join('');
  el('examples').innerHTML = t('examples').map(q =>
    '<button type="button" data-q="' + esc(q) + '">' + esc(q) + '</button>').join('');
  for (const b of el('examples').querySelectorAll('button')) {
    b.addEventListener('click', () => { el('q').value = b.dataset.q; el('form').requestSubmit(); });
  }
  el('btnAr').classList.toggle('on', lang === 'ar');
  el('btnEn').classList.toggle('on', lang === 'en');
  el('btnAr').setAttribute('aria-pressed', String(lang === 'ar'));
  el('btnEn').setAttribute('aria-pressed', String(lang === 'en'));
  if (last) render();
}

function loadingHtml() {
  const names = last && last.result ? last.result.parts.map(p => specLabel(p.name)).join(' · ') : '';
  return '<div class="card"><div class="loading"><span class="spin"></span><span>' +
    esc(t('working')) + (names ? ' — ' + esc(t('routerChose')) + ': ' + esc(names) : '') + '</span></div></div>';
}

function refuseHtml(title, body) {
  return '<div class="refuse"><b>' + esc(title) + '</b><p>' + esc(body) + '</p></div>';
}

function render() {
  const box = el('result');
  if (!last) { box.innerHTML = ''; return; }
  const r = last.result;
  const parts = [];
  const routeLine = r.parts.length
    ? '<p class="route">' + esc(t('routerChose')) + ': ' +
      r.parts.map(p => '<span class="chip">' + esc(specLabel(p.name)) + '</span>').join(' ') +
      ' — ' + esc(t('reasons')[r.reason] || '') + '</p>'
    : '';

  if (!r.parts.length) {
    parts.push(refuseHtml(t('noRouteTitle'), t('noRouteBody')));
    box.innerHTML = parts.join('');
    return;
  }
  if (!r.final && r.answers.length && r.answers.every(a => a.error)) {
    parts.push(refuseHtml(t('errTitle'), t('errBody')));
  } else if (!r.final) {
    parts.push(refuseHtml(t('noGroundTitle'), t('noGroundBody')));
  } else {
    parts.push(
      '<section class="card"><h2>' + esc(t('answer')) + '</h2>' +
      '<div class="final">' + esc(r.final) + '</div>' +
      '<p class="rowlabel">' + esc(t('contributors')) + '</p>' +
      '<div class="chips">' + r.contributors.map(n => '<span class="chip">' + esc(specLabel(n)) + '</span>').join('') + '</div>' +
      (r.sources.length ? '<p class="rowlabel">' + esc(t('sources')) + '</p><ul class="links">' +
        r.sources.map(l => '<li><a href="' + esc(l.url) + '" target="_blank" rel="noopener">' + esc(l.label) + '</a></li>').join('') +
        '</ul>' : '') +
      '</section>');
  }
  const rows = r.answers.map(a =>
    '<div class="trace-item"><div class="trace-head"><b>' + esc(specLabel(a.name)) + '</b>' +
    '<span class="tag ' + (a.grounded ? 'ok' : 'no') + '">' + esc(a.grounded ? t('grounded') : t('ungrounded')) + '</span></div>' +
    (a.grounded
      ? '<p class="trace-text">' + esc(a.text) + (a.source ? ' <a href="' + esc(a.source) + '" target="_blank" rel="noopener">↗</a>' : '') + '</p>'
      : '<p class="trace-text">' + esc(a.error ? t('errReason') + (a.reason && a.reason !== 'timeout' ? ' (' + a.reason + ')' : '') : (a.reason || '')) + '</p>') +
    '</div>').join('');
  parts.push(routeLine);
  parts.push('<details class="trace card"><summary>' + esc(t('trace')) + ' (' + r.answers.length + ')</summary>' +
    '<div class="trace-body">' + rows + '</div></details>');
  box.innerHTML = parts.join('');
}

async function run(q) {
  const btn = el('ask');
  btn.disabled = true;
  last = { result: { parts: routeQuestion(q).parts, answers: [], contributors: [], sources: [], final: '', reason: '' } };
  el('result').innerHTML = loadingHtml();
  try {
    last = { result: await ask(q) };
  } catch (e) {
    last = { result: { question: q, parts: [], reason: 'none', answers: [], contributors: [], sources: [], final: '' } };
  }
  render();
  btn.disabled = false;
}

function init() {
  try {
    const saved = localStorage.getItem('meq-lang');
    if (saved === 'en' || saved === 'ar') lang = saved;
  } catch (e) { /* private mode */ }
  el('btnAr').addEventListener('click', () => { lang = 'ar'; try { localStorage.setItem('meq-lang', lang); } catch (e) {} applyStatic(); });
  el('btnEn').addEventListener('click', () => { lang = 'en'; try { localStorage.setItem('meq-lang', lang); } catch (e) {} applyStatic(); });
  el('form').addEventListener('submit', e => {
    e.preventDefault();
    const q = el('q').value.trim();
    if (q) run(q);
  });
  applyStatic();
  return true;
}

return { init, ask, routeQuestion, SPECIALISTS, findCurrencies, indicatorFor, normAr };
});
