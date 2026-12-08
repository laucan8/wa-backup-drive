// Impor WhatsApp dari BACKUP LOKAL iPhone (Apple Devices / iTunes / Finder) — semua chat sekaligus,
// tanpa Export Chat satu per satu. Hanya untuk backup yang TIDAK terenkripsi.
//
// Struktur backup: <folder>/<UDID>/Manifest.db (tabel Files: fileID, domain, relativePath, flags)
// dan file aslinya di <folder>/<UDID>/<fileID[0..1]>/<fileID>.
// Data WhatsApp ada di domain "AppDomainGroup-group.net.whatsapp.WhatsApp.shared":
//   ChatStorage.sqlite  (database chat Core Data)  dan  Message/Media/<jid>/…  (media).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const store = require('./state');
const { kindOf } = require('./parser');

const APPLE_EPOCH = 978307200; // detik antara 1970-01-01 dan 2001-01-01
const DOMAINS = {
  'AppDomainGroup-group.net.whatsapp.WhatsApp.shared': 'WhatsApp',
  'AppDomainGroup-group.net.whatsapp.WhatsAppSMB.shared': 'WhatsApp Business',
};

const progress = { running: false, message: '', done: 0, total: 0, error: null };

function sqlite() {
  try {
    process.removeAllListeners('warning'); // sembunyikan ExperimentalWarning
    return require('node:sqlite');
  } catch {
    throw new Error(`Node.js ${process.version} belum mendukung SQLite bawaan. Pasang Node.js LTS terbaru (22.13+ / 24.x) dari nodejs.org lalu jalankan ulang aplikasi.`);
  }
}

function backupRoots() {
  const home = os.homedir();
  const c = [
    path.join(home, 'Apple', 'MobileSync', 'Backup'),                                   // Apple Devices / iTunes Store
    path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Apple Computer', 'MobileSync', 'Backup'), // iTunes lama
    path.join(home, 'Library', 'Application Support', 'MobileSync', 'Backup'),           // Mac
  ];
  if (store.state.settings.backupRoot) c.unshift(store.state.settings.backupRoot);
  return [...new Set(c)];
}

const plistStr = (xml, key) => {
  const m = new RegExp(`<key>${key}</key>\\s*<(string|date)>([^<]*)</`).exec(xml);
  return m ? m[2] : null;
};

// Daftar backup yang ditemukan.
function listBackups() {
  const out = [];
  for (const root of backupRoots()) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { continue; }
    for (const d of dirs) {
      const dir = path.join(root, d.name);
      if (!fs.existsSync(path.join(dir, 'Manifest.db'))) continue;
      let info = '';
      try { info = fs.readFileSync(path.join(dir, 'Info.plist'), 'utf8'); } catch {}
      let encrypted = null;
      try {
        const mp = fs.readFileSync(path.join(dir, 'Manifest.plist'));
        // Manifest.plist biner: cari kunci IsEncrypted lalu nilai bool (0x09 = true, 0x08 = false) dekat setelahnya.
        const s = mp.toString('latin1');
        if (s.startsWith('bplist')) encrypted = isEncryptedBinaryPlist(mp);
        else encrypted = /<key>IsEncrypted<\/key>\s*<true\/>/.test(s);
      } catch {}
      if (encrypted === null) encrypted = !canOpenManifest(dir);
      out.push({
        dir, id: d.name, encrypted,
        deviceName: plistStr(info, 'Device Name') || plistStr(info, 'Display Name') || d.name,
        productType: plistStr(info, 'Product Type'),
        iosVersion: plistStr(info, 'Product Version'),
        lastBackup: plistStr(info, 'Last Backup Date') || new Date(fs.statSync(path.join(dir, 'Manifest.db')).mtimeMs).toISOString(),
      });
    }
  }
  return out.sort((a, b) => String(b.lastBackup).localeCompare(String(a.lastBackup)));
}

// Parser minimal bplist00 untuk membaca kunci IsEncrypted di dictionary teratas.
function isEncryptedBinaryPlist(buf) {
  try {
    const trailer = buf.subarray(buf.length - 32);
    const offSize = trailer[6], refSize = trailer[7];
    const numObjects = Number(trailer.readBigUInt64BE(8));
    const top = Number(trailer.readBigUInt64BE(16));
    const tableOff = Number(trailer.readBigUInt64BE(24));
    const readInt = (pos, size) => { let v = 0; for (let i = 0; i < size; i++) v = v * 256 + buf[pos + i]; return v; };
    const objOff = i => readInt(tableOff + i * offSize, offSize);
    const lenOf = (pos) => {
      let len = buf[pos] & 0x0f, start = pos + 1;
      if (len === 0x0f) { const sz = 1 << (buf[pos + 1] & 0x0f); len = readInt(pos + 2, sz); start = pos + 2 + sz; }
      return { len, start };
    };
    const readObj = (i) => {
      const pos = objOff(i), type = buf[pos] >> 4;
      if (buf[pos] === 0x08) return false;
      if (buf[pos] === 0x09) return true;
      if (type === 0x5) { const { len, start } = lenOf(pos); return buf.toString('latin1', start, start + len); }
      if (type === 0x6) { const { len, start } = lenOf(pos); return buf.subarray(start, start + len * 2).swap16().toString('utf16le'); }
      if (type === 0xd) {
        const { len, start } = lenOf(pos);
        const o = {};
        for (let k = 0; k < len; k++) {
          const key = readObj(readInt(start + k * refSize, refSize));
          if (key === 'IsEncrypted') o[key] = readObj(readInt(start + (len + k) * refSize, refSize));
        }
        return o;
      }
      return null;
    };
    if (top >= numObjects) return null;
    const root = readObj(top);
    return root && typeof root.IsEncrypted === 'boolean' ? root.IsEncrypted : null;
  } catch { return null; }
}

function canOpenManifest(dir) {
  try {
    const { DatabaseSync } = sqlite();
    const db = new DatabaseSync(path.join(dir, 'Manifest.db'), { readOnly: true });
    db.prepare('SELECT count(*) n FROM Files').get();
    db.close();
    return true;
  } catch { return false; }
}

const pad = n => String(n).padStart(2, '0');
function fmtDate(sec) {
  const d = new Date((sec + APPLE_EPOCH) * 1000);
  return {
    month: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`,
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`,
  };
}
const safe = n => String(n || '').replace(/[<>:"\/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100);
const jidNumber = j => String(j || '').split('@')[0];

const TYPE_LABEL = { 1: 'foto', 2: 'video', 3: 'audio', 4: 'kontak', 5: 'lokasi', 8: 'dokumen', 11: 'GIF', 15: 'stiker' };

/**
 * Impor semua chat WhatsApp dari satu folder backup. Membuat satu "impor" per chat.
 * File media TIDAK disalin ke staging: dirujuk langsung dari folder backup (hemat disk);
 * hanya transkrip per bulan yang dibuat di staging.
 */
async function importFromBackup(dir, { includeStatus = false } = {}) {
  if (progress.running) throw new Error('Impor dari backup sedang berjalan.');
  Object.assign(progress, { running: true, message: 'Membuka Manifest.db…', done: 0, total: 0, error: null });
  const created = [];
  try {
    const { DatabaseSync } = sqlite();
    let manifest;
    try {
      manifest = new DatabaseSync(path.join(dir, 'Manifest.db'), { readOnly: true });
      manifest.prepare('SELECT count(*) n FROM Files').get();
    } catch {
      throw new Error('Manifest.db tidak bisa dibaca — backup ini kemungkinan TERENKRIPSI. Di Apple Devices, matikan "Encrypt local backup" (perlu kata sandi backup), lalu backup ulang.');
    }

    const fileFor = new Map(); // "domain|relativePath" -> path file di backup
    const rows = manifest.prepare(`SELECT fileID, domain, relativePath FROM Files WHERE flags = 1 AND (${Object.keys(DOMAINS).map(() => 'domain = ?').join(' OR ')})`).all(...Object.keys(DOMAINS));
    manifest.close();
    if (!rows.length) throw new Error('Backup ini tidak berisi data WhatsApp. Pastikan WhatsApp terpasang saat backup dan backup selesai 100%.');
    for (const r of rows) fileFor.set(`${r.domain}|${r.relativePath}`, path.join(dir, r.fileID.slice(0, 2), r.fileID));

    for (const [domain, appName] of Object.entries(DOMAINS)) {
      const chatDbPath = fileFor.get(`${domain}|ChatStorage.sqlite`);
      if (!chatDbPath || !fs.existsSync(chatDbPath)) continue;
      // Salin database ke staging (sekaligus ikut dibackup sebagai arsip mentah).
      const dbImp = baseImport('backup', `_Database ${appName}`, `Backup iPhone ${path.basename(dir)}`);
      const dbDir = path.join(store.dirs.staging, dbImp.id);
      fs.mkdirSync(dbDir, { recursive: true });
      for (const extra of ['ChatStorage.sqlite', 'ContactsV2.sqlite', 'CallHistory.sqlite']) {
        const src = fileFor.get(`${domain}|${extra}`);
        if (!src || !fs.existsSync(src)) continue;
        fs.copyFileSync(src, path.join(dbDir, extra));
        dbImp.files.push(fileEntry({ name: extra, local: extra, size: fs.statSync(path.join(dbDir, extra)).size, month: null, kind: 'dokumen' }));
      }
      dbImp.status = 'siap'; created.push(dbImp.id); store.save();

      const db = new DatabaseSync(path.join(dbDir, 'ChatStorage.sqlite'), { readOnly: true });
      const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
      const mCols = cols('ZWAMESSAGE'), miCols = cols('ZWAMEDIAITEM');
      const has = (set, c) => set.has(c);

      const members = new Map();
      try {
        for (const g of db.prepare('SELECT Z_PK, ZMEMBERJID, ZCONTACTNAME, ZFIRSTNAME FROM ZWAGROUPMEMBER').iterate())
          members.set(g.Z_PK, g.ZCONTACTNAME || g.ZFIRSTNAME || jidNumber(g.ZMEMBERJID));
      } catch {}
      const pushNames = new Map();
      try { for (const p of db.prepare('SELECT ZJID, ZPUSHNAME FROM ZWAPROFILEPUSHNAME').iterate()) pushNames.set(p.ZJID, p.ZPUSHNAME); } catch {}

      const chats = db.prepare('SELECT Z_PK, ZCONTACTJID, ZPARTNERNAME, ZSESSIONTYPE FROM ZWACHATSESSION').all();
      progress.total += chats.length;
      const usedNames = new Set();
      const msgSql = `SELECT m.Z_PK, m.ZMESSAGEDATE d, m.ZISFROMME me, m.ZTEXT t, m.ZFROMJID fj, ${has(mCols, 'ZPUSHNAME') ? 'm.ZPUSHNAME' : 'NULL'} pn,
          m.ZGROUPMEMBER gm, m.ZMESSAGETYPE ty, mi.ZMEDIALOCALPATH p, ${has(miCols, 'ZTITLE') ? 'mi.ZTITLE' : 'NULL'} title
        FROM ZWAMESSAGE m LEFT JOIN ZWAMEDIAITEM mi ON mi.Z_PK = m.ZMEDIAITEM
        WHERE m.ZCHATSESSION = ? ORDER BY m.ZMESSAGEDATE, m.Z_PK`;
      const msgStmt = db.prepare(msgSql);

      for (const chat of chats) {
        const jid = chat.ZCONTACTJID || '';
        if (!includeStatus && /status@broadcast/.test(jid)) { progress.done++; continue; }
        let name = safe(chat.ZPARTNERNAME) || jidNumber(jid) || `Chat ${chat.Z_PK}`;
        if (appName !== 'WhatsApp') name = `${name} (WA Business)`;
        if (usedNames.has(name.toLowerCase())) name = `${name} (${jidNumber(jid)})`;
        usedNames.add(name.toLowerCase());
        progress.message = `Membaca chat: ${name}`;

        const imp = baseImport('backup', name, `Backup iPhone · ${appName}`);
        const tdir = path.join(store.dirs.staging, imp.id);
        fs.mkdirSync(tdir, { recursive: true });
        const months = {};
        const usedFile = new Set();
        let count = 0, first = null, last = null, missing = 0;
        const isGroup = /@g\.us$/.test(jid);

        for (const m of msgStmt.iterate(chat.Z_PK)) {
          if (m.d == null) continue;
          count++;
          const t = fmtDate(m.d);
          if (!first) first = t.day; last = t.day;
          const who = m.me ? 'Saya' : isGroup ? (members.get(m.gm) || m.pn || pushNames.get(m.fj) || jidNumber(m.fj) || '?') : (chat.ZPARTNERNAME || jidNumber(jid));
          let line = `[${t.day} ${t.time}] ${who}: `;
          if (m.p) {
            const rel = 'Message/' + String(m.p).replace(/^\/+/, '').replace(/^Message\//, '');
            const src = fileFor.get(`${domain}|${rel}`);
            const ext = path.extname(m.p) || '';
            let fname = m.ty === 8 && m.title ? `${t.day} ${safe(m.title)}` : `${t.day} ${t.time.replace(/\./g, '')} ${TYPE_LABEL[m.ty] || 'media'}${ext}`;
            if (m.ty === 8 && m.title && !path.extname(fname) && ext) fname += ext;
            let n = 1, base = fname;
            while (usedFile.has(`${t.month}/${fname}`.toLowerCase())) { const e = path.extname(base); fname = `${base.slice(0, base.length - e.length)} (${++n})${e}`; }
            if (src && fs.existsSync(src)) {
              usedFile.add(`${t.month}/${fname}`.toLowerCase());
              imp.files.push(fileEntry({ name: fname, local: null, src, size: fs.statSync(src).size, month: t.month, kind: kindOf(fname) }));
              line += `<lampiran: ${fname}>`;
            } else {
              missing++;
              line += `<${TYPE_LABEL[m.ty] || 'media'} tidak ada di iPhone/backup>`;
            }
            if (m.t) line += ' ' + m.t;
            if (m.title && m.ty !== 8) line += ' ' + m.title;
          } else {
            line += m.t != null ? m.t : (TYPE_LABEL[m.ty] ? `<${TYPE_LABEL[m.ty]}>` : '<pesan sistem>');
          }
          (months[t.month] ||= []).push(line);
        }

        for (const [month, lines] of Object.entries(months)) {
          const nm = `percakapan-${month}.txt`;
          fs.writeFileSync(path.join(tdir, nm), lines.join('\n') + '\n', 'utf8');
          imp.files.push(fileEntry({ name: nm, local: nm, size: fs.statSync(path.join(tdir, nm)).size, month, kind: 'teks' }));
        }
        imp.stats = { messages: count, firstDate: first, lastDate: last, omitted: 0, missing, source: 'backup' };
        if (missing) imp.warnings.push(`${missing} media tercatat di chat tetapi tidak ada di backup (biasanya belum pernah diunduh ke iPhone atau sudah dihapus). Tidak ada yang hilang dari iPhone karena media itu memang tidak tersimpan di sana.`);
        if (!imp.files.length) { delete store.state.imports[imp.id]; fs.rmSync(tdir, { recursive: true, force: true }); }
        else { imp.status = 'siap'; imp.progress = 100; created.push(imp.id); }
        progress.done++;
        store.save();
        await new Promise(r => setImmediate(r)); // beri kesempatan server melayani dashboard
      }
      db.close();
    }
    progress.message = `Selesai: ${created.length} chat diimpor dari backup.`;
  } catch (e) {
    progress.error = e.message;
    progress.message = 'Gagal: ' + e.message;
  } finally {
    progress.running = false;
    store.save();
  }
  return created;
}

function baseImport(kind, chatName, sourceName) {
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const imp = { id, kind, chatName, sourceName, createdAt: Date.now(), status: 'mengekstrak', progress: 0, files: [], warnings: [], stats: {}, verify: null, error: null };
  store.state.imports[id] = imp;
  return imp;
}
function fileEntry(f) {
  return { md5: null, mtime: null, uploaded: 0, driveId: null, session: null, state: 'menunggu', error: null, ...f };
}

// Arahkan folder backup Apple Devices (di C:) ke drive lain lewat junction — tanpa hak admin.
function redirectBackupFolder(target) {
  if (process.platform !== 'win32') throw new Error('Fitur ini hanya untuk Windows.');
  const link = backupRoots().find(r => /Apple[\\/]MobileSync[\\/]Backup$/.test(r) && !/Roaming/.test(r));
  if (!path.isAbsolute(target)) throw new Error('Tujuan harus path lengkap, mis. D:\\iPhoneBackup');
  if (fs.existsSync(link)) {
    const st = fs.lstatSync(link);
    if (st.isSymbolicLink()) return { link, target: fs.readlinkSync(link), already: true };
    if (fs.readdirSync(link).length) throw new Error(`Folder ${link} sudah berisi backup. Pindahkan isinya manual dulu atau hapus backup lama di Apple Devices.`);
    fs.rmdirSync(link);
  }
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, 'junction');
  return { link, target };
}

module.exports = { redirectBackupFolder, listBackups, importFromBackup, progress, backupRoots, isEncryptedBinaryPlist };
