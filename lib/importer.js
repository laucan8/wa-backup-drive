// Mengimpor .zip hasil Export Chat (atau media lepas): ekstrak, hitung MD5, kelompokkan per bulan,
// buat transkrip per bulan, dan catat media yang TIDAK ikut diekspor.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const yauzl = require('yauzl');
const { parseChat, dateFromFilename, chatNameFromZip, kindOf } = require('./parser');
const store = require('./state');

const newId = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const safeLocal = n => n.replace(/[<>:"\/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || 'file';
const monthOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

function md5File(p) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('md5');
    fs.createReadStream(p).on('data', c => h.update(c)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}

function uniqueName(dir, name, used) {
  let n = name, i = 1;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  while (used.has(n.toLowerCase())) n = `${base} (${++i})${ext}`;
  used.add(n.toLowerCase());
  return n;
}

// Ekstrak seluruh entri zip ke dir (rata/flat, aman dari zip-slip karena hanya basename yang dipakai).
function extractZip(zipPath, dir, onProgress) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) return reject(new Error('File .zip tidak bisa dibuka (rusak atau belum selesai tersalin): ' + err.message));
      const out = [], used = new Set();
      let done = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve(out));
      zip.on('entry', entry => {
        const fname = entry.fileName;
        if (/\/$/.test(fname) || /(^|\/)__MACOSX\//.test(fname) || /(^|\/)\.DS_Store$/.test(fname)) { zip.readEntry(); return; }
        const name = path.posix.basename(fname.replace(/\\/g, '/'));
        const local = uniqueName(dir, safeLocal(name), used);
        zip.openReadStream(entry, (e, rs) => {
          if (e) return reject(e);
          const h = crypto.createHash('md5');
          const ws = fs.createWriteStream(path.join(dir, local));
          rs.on('data', c => h.update(c));
          rs.pipe(ws);
          ws.on('finish', () => {
            out.push({ name, local, size: entry.uncompressedSize, md5: h.digest('hex'), mtime: entry.getLastModDate().getTime() });
            onProgress && onProgress(++done, zip.entryCount);
            zip.readEntry();
          });
          ws.on('error', reject);
        });
      });
      zip.readEntry();
    });
  });
}

function baseImport(kind, chatName, sourceName) {
  const id = newId();
  const imp = {
    id, kind, chatName, sourceName, createdAt: Date.now(), status: 'mengekstrak', progress: 0,
    files: [], warnings: [], stats: {}, verify: null, error: null,
  };
  store.state.imports[id] = imp;
  store.save();
  return imp;
}

async function importZip(zipPath, originalName, { deleteZipAfter = true } = {}) {
  const imp = baseImport('zip', chatNameFromZip(originalName), originalName);
  const dir = path.join(store.dirs.staging, imp.id);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const entries = await extractZip(zipPath, dir, (d, t) => { imp.progress = Math.round(d / t * 100); store.save(); });
    const chatEntry = entries.find(e => /^_chat\.txt$/i.test(e.name)) || entries.find(e => /\.txt$/i.test(e.name) && /whatsapp/i.test(e.name));
    let parsed = null;
    if (chatEntry) {
      parsed = parseChat(fs.readFileSync(path.join(dir, chatEntry.local), 'utf8'));
    } else {
      imp.warnings.push('Tidak ada _chat.txt di dalam zip — hanya media yang dibackup. Pastikan ini memang hasil Export Chat.');
    }

    const files = [];
    const present = new Set();
    for (const e of entries) {
      if (e === chatEntry) continue;
      present.add(e.name);
      const month = (parsed && parsed.attachments[e.name]) || dateFromFilename(e.name) || monthOf(new Date(e.mtime));
      files.push({ ...e, month, kind: kindOf(e.name) });
    }

    if (chatEntry) {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2');
      files.push({ ...chatEntry, name: `_chat_ekspor-${stamp}.txt`, month: null, kind: 'teks' });
      // Transkrip per bulan -> diletakkan di folder bulan masing-masing.
      const tdir = path.join(dir, '_transkrip');
      fs.mkdirSync(tdir, { recursive: true });
      for (const [month, text] of Object.entries(parsed.months)) {
        const nm = `percakapan-${month}.txt`;
        const p = path.join(tdir, nm);
        fs.writeFileSync(p, text, 'utf8');
        files.push({ name: nm, local: path.join('_transkrip', nm), size: fs.statSync(p).size, md5: await md5File(p), month, kind: 'teks' });
      }
      const missing = Object.keys(parsed.attachments).filter(n => !present.has(n));
      imp.stats = {
        messages: parsed.messageCount, firstDate: parsed.firstDate, lastDate: parsed.lastDate,
        dateOrder: parsed.order, omitted: parsed.omittedCount, missing: missing.length,
      };
      if (parsed.omittedCount > 0 || missing.length > 0) {
        imp.warnings.push(`${parsed.omittedCount + missing.length} media disebut di chat tetapi TIDAK ikut dalam ekspor (tertulis "omitted"/tidak ada di zip). ` +
          'Media tersebut hanya ada di iPhone — jangan hapus media lama chat ini sebelum diamankan lewat "Save to Camera Roll" atau ekspor ulang.');
      }
      if (parsed.messageCount >= 9900) {
        imp.warnings.push(`Chat berisi ${parsed.messageCount} pesan — kemungkinan terpotong batas ekspor WhatsApp. Pesan/media sebelum ${parsed.firstDate} kemungkinan tidak ikut.`);
      }
    }

    imp.files = files.map(f => ({ ...f, uploaded: 0, driveId: null, session: null, state: 'menunggu', error: null }));
    imp.status = 'siap';
    imp.progress = 100;
    if (deleteZipAfter) fs.rmSync(zipPath, { force: true });
  } catch (err) {
    imp.status = 'gagal';
    imp.error = err.message;
  }
  store.save();
  return imp;
}

// Media lepas (mis. foto/video dari Camera Roll yang disalin ke komputer).
async function importLoose(items, chatName = 'Media Lepas (Camera Roll)') {
  const imp = baseImport('lepas', chatName, `${items.length} file`);
  const dir = path.join(store.dirs.staging, imp.id);
  fs.mkdirSync(dir, { recursive: true });
  const used = new Set();
  try {
    for (const it of items) {
      const local = uniqueName(dir, safeLocal(it.name), used);
      fs.renameSync(it.path, path.join(dir, local));
      const p = path.join(dir, local);
      const month = dateFromFilename(it.name) || (it.lastModified ? monthOf(new Date(it.lastModified)) : 'tanpa-tanggal');
      imp.files.push({ name: it.name, local, size: fs.statSync(p).size, md5: await md5File(p), month, kind: kindOf(it.name), uploaded: 0, driveId: null, session: null, state: 'menunggu', error: null });
    }
    imp.status = 'siap';
    imp.progress = 100;
  } catch (err) {
    imp.status = 'gagal'; imp.error = err.message;
  }
  store.save();
  return imp;
}

// Pindai folder inbox/ untuk .zip yang ditaruh manual (cocok untuk file sangat besar).
async function scanInbox() {
  const doneDir = path.join(store.dirs.inbox, '_sudah-diimpor');
  fs.mkdirSync(doneDir, { recursive: true });
  const all = fs.readdirSync(store.dirs.inbox, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
  const zips = all.filter(n => /\.zip$/i.test(n));
  const media = all.filter(n => /\.(jpe?g|png|heic|heif|gif|webp|mp4|mov|m4v|3gp|opus|m4a|mp3|aac|pdf|docx?|xlsx?|pptx?)$/i.test(n));
  const res = [];
  if (media.length) {
    // Foto/video lepas (mis. hasil impor Camera Roll): dipindahkan ke staging, tanggal dari waktu file.
    const items = media.map(n => { const p = path.join(store.dirs.inbox, n); return { path: p, name: n, lastModified: fs.statSync(p).mtimeMs }; });
    res.push((await importLoose(items)).id);
  }
  for (const n of zips) {
    const p = path.join(store.dirs.inbox, n);
    const imp = await importZip(p, n, { deleteZipAfter: false });
    if (imp.status !== 'gagal') fs.renameSync(p, path.join(doneDir, n));
    res.push(imp.id);
  }
  return res;
}

module.exports = { importZip, importLoose, scanInbox, extractZip, md5File };
