// Parser _chat.txt hasil Export Chat WhatsApp (format iPhone, juga mengenali format Android).
// iPhone : [05/01/24, 10.22.33] Budi: halo
//          [1/5/24, 10:22:33 AM] Budi: ‎<attached: 00000012-PHOTO-2024-01-05-10-22-33.jpg>
// Android: 05/01/24, 10.22 - Budi: halo

const IOS_RE = /^\[(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]\s?(.*)$/;
const AND_RE = /^(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\s[-–]\s(.*)$/;

// <attached: file.jpg>, <terlampir: file.jpg>, dsb. (bahasa apa pun: "<kata: nama.ext>")
const ATTACH_RE = /<[^<>:]{1,30}:\s*([^<>\/\\]+?\.[A-Za-z0-9]{2,5})>/g;
// Android: "IMG-20240105-WA0001.jpg (file attached)"
const ATTACH_ANDROID_RE = /([^\s<>:\/\\][^<>:\/\\]*?\.[A-Za-z0-9]{2,5}) \((?:file attached|file terlampir|berkas terlampir)\)/g;
// Media yang TIDAK ikut diekspor: "image omitted", "<Media omitted>", "gambar tidak disertakan", ...
const OMITTED_RE = /^<?[\p{L}\s]{0,30}(omitted|tidak disertakan|dihilangkan|tidak dilampirkan)>?$/iu;

function clean(line) {
  return line.replace(/^[‎‏﻿]+/, '').replace(/\r$/, '');
}

function matchHeader(line) {
  const m = IOS_RE.exec(line) || AND_RE.exec(line);
  if (!m) return null;
  return { a: +m[1], b: +m[2], c: +m[3], aLen: m[1].length, h: +m[4], min: +m[5], s: m[6] ? +m[6] : 0, ampm: m[7], rest: m[8] };
}

// Tentukan urutan tanggal dari seluruh baris: YMD, DMY, atau MDY. Default DMY (lazim di Indonesia).
function detectOrder(headers) {
  if (headers.some(x => x.aLen === 4)) return 'YMD';
  if (headers.some(x => x.a > 12)) return 'DMY';
  if (headers.some(x => x.b > 12)) return 'MDY';
  return 'DMY';
}

function toDate(x, order) {
  let y, mo, d;
  if (order === 'YMD') { y = x.a; mo = x.b; d = x.c; }
  else if (order === 'MDY') { mo = x.a; d = x.b; y = x.c; }
  else { d = x.a; mo = x.b; y = x.c; }
  if (y < 100) y += 2000;
  let h = x.h;
  if (x.ampm) {
    const pm = /^p/i.test(x.ampm);
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, mo, d, h, min: x.min, s: x.s };
}

const pad = n => String(n).padStart(2, '0');
const monthKey = t => `${t.y}-${pad(t.mo)}`;

// Tanggal dari nama file media WhatsApp.
function dateFromFilename(name) {
  let m = /(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/.exec(name); // iPhone: 00000012-PHOTO-2024-01-05-10-22-33.jpg
  if (m) return `${m[1]}-${m[2]}`;
  m = /(?:IMG|VID|AUD|PTT|DOC|STK)-(20\d{2})(\d{2})(\d{2})-WA/i.exec(name); // Android
  if (m) return `${m[1]}-${m[2]}`;
  m = /(20\d{2})[-_]?(\d{2})[-_]?(\d{2})[ _T-]?(?:at )?\d{2}[.:_-]?\d{2}/.exec(name); // "WhatsApp Image 2024-01-05 at 10.22.33", "IMG_20240105_102233"
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
  return null;
}

/**
 * @param {string} text isi _chat.txt
 * @returns {{order, messageCount, firstDate, lastDate, attachments: Object<string,string>, omittedCount, months: Object<string,string>}}
 */
function parseChat(text) {
  const lines = text.replace(/^﻿/, '').split('\n').map(clean);
  const headers = [];
  for (const l of lines) { const h = matchHeader(l); if (h) headers.push(h); }
  const order = detectOrder(headers);

  const months = {};       // 'YYYY-MM' -> transkrip bulan itu
  const attachments = {};  // nama file -> 'YYYY-MM'
  let omittedCount = 0, messageCount = 0, first = null, last = null;
  let curMonth = null;

  const push = (month, line) => { (months[month] ||= []).push(line); };

  for (const line of lines) {
    const h = matchHeader(line);
    if (h) {
      const t = toDate(h, order);
      if (t) {
        messageCount++;
        curMonth = monthKey(t);
        const iso = `${t.y}-${pad(t.mo)}-${pad(t.d)}`;
        if (!first || iso < first) first = iso;
        if (!last || iso > last) last = iso;
        const body = h.rest.replace(/^[^:]{1,80}?:\s/, '').replace(/[‎‏]/g, '').trim();
        if (OMITTED_RE.test(body)) omittedCount++;
      }
    }
    if (!curMonth) { if (line.trim()) push('tanpa-tanggal', line); continue; }
    push(curMonth, line);
    for (const re of [ATTACH_RE, ATTACH_ANDROID_RE]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line.replace(/[‎‏]/g, '')))) attachments[m[1].trim()] = curMonth;
    }
  }

  const monthText = {};
  for (const [k, v] of Object.entries(months)) monthText[k] = v.join('\n') + '\n';
  return { order, messageCount, firstDate: first, lastDate: last, attachments, omittedCount, months: monthText };
}

// "WhatsApp Chat - Budi Santoso.zip" -> "Budi Santoso"
function chatNameFromZip(fileName) {
  let n = fileName.replace(/\.zip$/i, '').replace(/[_]+/g, ' ').trim();
  n = n.replace(/^WhatsApp\s+(Chat|Obrolan)\s*(-|–|with|dengan|dgn)?\s*/i, '');
  n = n.replace(/\s*\(\d+\)$/, '').trim();
  return n || 'Tanpa Nama';
}

const KINDS = {
  foto: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'gif', 'bmp', 'tif', 'tiff'],
  video: ['mp4', 'mov', 'm4v', '3gp', 'avi', 'mkv', 'webm'],
  audio: ['opus', 'm4a', 'mp3', 'aac', 'ogg', 'wav', 'amr', 'caf'],
};
function kindOf(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (/STICKER/i.test(name) || ext === 'webp' || ext === 'was') return 'stiker';
  for (const [k, list] of Object.entries(KINDS)) if (list.includes(ext)) return k;
  if (ext === 'txt' && /^_chat|^percakapan-/.test(name)) return 'teks';
  return 'dokumen';
}

module.exports = { parseChat, dateFromFilename, chatNameFromZip, kindOf, detectOrder };
