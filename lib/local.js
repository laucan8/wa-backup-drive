// Backup ke folder di laptop: <folder>/<nama chat>/<tahun-bulan>/<file>, lalu verifikasi ukuran & MD5.
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./state');
const { md5File } = require('./importer');

const status = { running: false, message: 'Belum dimulai', current: null, lastError: null };
const queue = [];

function defaultDir() {
  return path.join(os.homedir(), 'Documents', 'Backup WhatsApp');
}
function targetDir() {
  return store.state.settings.localDir || process.env.LOCAL_BACKUP_DIR || defaultDir();
}
const safe = n => String(n).replace(/[<>:"\/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 150) || '_';

// Sumber file: salinan staging; kalau staging sudah dibersihkan, pakai salinan laptop.
function sourcePath(imp, f) {
  if (f.local) {
    const st = path.join(store.dirs.staging, imp.id, f.local);
    if (fs.existsSync(st)) return st;
  }
  if (f.src && fs.existsSync(f.src)) return f.src; // langsung dari folder backup iPhone
  if (f.localRel && imp.local && imp.local.dir) {
    const lp = path.join(imp.local.dir, f.localRel);
    if (fs.existsSync(lp)) return lp;
  }
  return null;
}

async function copyVerified(src, dest) {
  await fs.promises.copyFile(src, dest);
  return md5File(dest);
}

async function backupImport(imp) {
  const root = targetDir();
  const chatDir = path.join(root, safe(imp.chatName));
  imp.local = { status: 'menyalin', dir: root, done: 0, total: imp.files.length, at: null, mismatches: [] };
  store.save();
  let bytes = 0;
  for (const f of imp.files) {
    status.current = `${imp.chatName} › ${f.name}`;
    const dir = f.month ? path.join(chatDir, safe(f.month)) : chatDir;
    fs.mkdirSync(dir, { recursive: true });
    const src = sourcePath(imp, f);
    // Sudah ada salinan identik? lewati.
    if (f.localRel && f.md5 && fs.existsSync(path.join(root, f.localRel))) {
      const p = path.join(root, f.localRel);
      if (fs.statSync(p).size === f.size && (await md5File(p)) === f.md5) { imp.local.done++; bytes += f.size; continue; }
    }
    if (!src) { imp.local.mismatches.push(`${f.name} (file sumber hilang)`); imp.local.done++; continue; }
    if (!f.md5) f.md5 = await md5File(src);
    let name = safe(f.name), n = 1, dest;
    for (;;) {
      dest = path.join(dir, name);
      if (!fs.existsSync(dest)) break;
      if (fs.statSync(dest).size === f.size && (await md5File(dest)) === f.md5) break; // identik: pakai yang ada
      const ext = path.extname(f.name);
      name = safe(`${f.name.slice(0, f.name.length - ext.length)} (${++n})${ext}`);
    }
    let md5 = fs.existsSync(dest) ? f.md5 : await copyVerified(src, dest);
    if (md5 !== f.md5 || fs.statSync(dest).size !== f.size) {
      md5 = await copyVerified(src, dest); // coba sekali lagi
    }
    if (md5 !== f.md5 || fs.statSync(dest).size !== f.size) imp.local.mismatches.push(f.name);
    else { f.localRel = path.relative(root, dest); bytes += f.size; }
    imp.local.done++;
    store.save();
  }
  const total = imp.files.reduce((s, f) => s + f.size, 0);
  imp.local.bytes = bytes;
  imp.local.at = Date.now();
  imp.local.chatDir = chatDir;
  imp.local.status = imp.local.mismatches.length === 0 && bytes === total ? 'terverifikasi' : 'gagal';
  store.save();
}

async function run() {
  if (status.running) return;
  status.running = true;
  try {
    while (queue.length) {
      const imp = store.state.imports[queue.shift()];
      if (!imp || !['siap', 'mengunggah', 'terverifikasi', 'perlu-tindakan'].includes(imp.status)) continue;
      status.message = `Menyalin ke laptop: ${imp.chatName}`;
      try { await backupImport(imp); }
      catch (e) { status.lastError = e.message; imp.local = { ...(imp.local || {}), status: 'gagal', error: e.message }; store.save(); }
    }
    status.message = 'Selesai menyalin ke laptop.';
  } finally {
    status.running = false; status.current = null;
  }
}

function enqueue(ids) {
  for (const id of ids) if (!queue.includes(id)) queue.push(id);
  run();
}
function enqueuePending() {
  enqueue(Object.values(store.state.imports)
    .filter(i => ['siap', 'mengunggah', 'terverifikasi', 'perlu-tindakan'].includes(i.status) && !(i.local && i.local.status === 'terverifikasi'))
    .map(i => i.id));
}

module.exports = { status, enqueue, enqueuePending, targetDir, defaultDir, sourcePath };
