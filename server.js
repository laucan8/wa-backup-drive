// WA Backup Drive — server lokal. Hanya mendengarkan di 127.0.0.1 (tidak bisa diakses dari jaringan lain).
// Muat pengaturan opsional dari file .env (KUNCI=nilai) sebelum modul lain dibaca.
try {
  for (const line of require('fs').readFileSync(require('path').join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* .env tidak wajib */ }
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const store = require('./lib/state');
const drive = require('./lib/drive');
const worker = require('./lib/worker');
const importer = require('./lib/importer');
const local = require('./lib/local');
const iosbackup = require('./lib/iosbackup');

const PORT = Number(process.env.PORT || 3000);
drive.setPort(PORT);

// Impor yang terputus saat aplikasi ditutup ditandai gagal (zip-nya dihapus hanya bila sukses).
for (const imp of Object.values(store.state.imports)) {
  if (imp.status === 'mengekstrak') { imp.status = 'gagal'; imp.error = 'Aplikasi ditutup saat ekstrak. Hapus entri ini lalu impor ulang file .zip.'; }
  if (imp.status === 'memverifikasi') imp.status = 'mengunggah';
}
store.save();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.diskStorage({
    destination: store.dirs.incoming,
    filename: (req, file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}`),
  }),
});

const fixName = n => Buffer.from(n, 'latin1').toString('utf8'); // multer menerima nama file sebagai latin1

// ---------- ringkasan untuk dashboard ----------
const parseSize = s => {
  const m = /([\d.,]+)\s*(KB|MB|GB|TB)?/i.exec(String(s || ''));
  if (!m) return 0;
  const v = parseFloat(m[1].replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
  return Math.round(v * ({ KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[(m[2] || 'MB').toUpperCase()]));
};

function summarize() {
  const chats = {};
  for (const imp of Object.values(store.state.imports)) {
    const c = chats[imp.chatName] ||= { name: imp.chatName, imports: [], total: 0, media: 0, uploaded: 0, freeable: 0, pendingMedia: 0, localBytes: 0, localFreeable: 0, byKind: {}, warnings: 0, verified: true, localVerified: true };
    const total = imp.files.reduce((s, f) => s + f.size, 0);
    const media = imp.files.filter(f => f.kind !== 'teks').reduce((s, f) => s + f.size, 0);
    const uploaded = imp.files.reduce((s, f) => s + (f.state === 'terunggah' ? f.size : Math.min(f.uploaded || 0, f.size)), 0);
    for (const f of imp.files) c.byKind[f.kind] = (c.byKind[f.kind] || 0) + f.size;
    c.total += total; c.media += media; c.uploaded += uploaded; c.warnings += imp.warnings.length;
    if (imp.status === 'terverifikasi') c.freeable += media; else { c.pendingMedia += media; c.verified = false; }
    const lok = imp.local && imp.local.status === 'terverifikasi';
    if (lok) { c.localBytes += total; c.localFreeable += media; } else c.localVerified = false;
    c.imports.push({
      id: imp.id, kind: imp.kind, sourceName: imp.sourceName, status: imp.status, progress: imp.progress, createdAt: imp.createdAt,
      count: imp.files.length, total, media, uploaded, stats: imp.stats, warnings: imp.warnings, verify: imp.verify, error: imp.error,
      failed: imp.files.filter(f => f.state === 'gagal').map(f => ({ name: f.name, error: f.error })).slice(0, 20),
      months: [...new Set(imp.files.map(f => f.month).filter(Boolean))].sort(),
      staged: fs.existsSync(path.join(store.dirs.staging, imp.id)),
      local: imp.local || null,
    });
  }
  const list = Object.values(chats).sort((a, b) => b.media - a.media);
  const norm = s => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const targets = store.state.targets.map(t => {
    const c = chats[Object.keys(chats).find(n => norm(n) === norm(t.name))];
    return { ...t, bytes: parseSize(t.size), state: !c ? 'belum' : c.verified ? 'terverifikasi' : c.localVerified ? 'laptop' : 'proses' };
  });
  const sum = k => list.reduce((s, c) => s + c[k], 0);
  return {
    chats: list, targets,
    totals: {
      chats: list.length, total: sum('total'), uploaded: sum('uploaded'), freeable: sum('freeable'), pendingMedia: sum('pendingMedia'),
      localBytes: sum('localBytes'), localFreeable: sum('localFreeable'),
      targetsNotStarted: targets.filter(t => t.state === 'belum').reduce((s, t) => s + t.bytes, 0),
    },
  };
}

let accountCache = { at: 0, data: null };
async function account() {
  if (!drive.isAuthed()) return null;
  if (Date.now() - accountCache.at < 60000 && accountCache.data) return accountCache.data;
  try {
    const a = await drive.about();
    accountCache = { at: Date.now(), data: { email: a.user.emailAddress, name: a.user.displayName, quota: a.storageQuota } };
  } catch (e) {
    accountCache = { at: Date.now(), data: { error: e.message } };
  }
  return accountCache.data;
}

// ---------- API ----------
app.get('/api/state', async (req, res) => {
  const files = Object.values(store.state.imports).flatMap(i => i.files);
  res.json({
    hasCredentials: !!(() => { try { return drive.readCredentials(); } catch { return null; } })(),
    authed: drive.isAuthed(),
    expectedAccount: process.env.GOOGLE_ACCOUNT || null,
    account: await account(),
    settings: store.state.settings,
    worker: { ...worker.status, current: Object.values(worker.status.current) },
    local: { ...local.status, dir: local.targetDir(), defaultDir: local.defaultDir() },
    iosImport: iosbackup.progress,
    queue: {
      waiting: files.filter(f => f.state === 'menunggu' || f.state === 'mengunggah').length,
      waitingBytes: files.filter(f => f.state === 'menunggu' || f.state === 'mengunggah').reduce((s, f) => s + f.size - (f.uploaded || 0), 0),
      failed: files.filter(f => f.state === 'gagal').length,
    },
    inbox: store.dirs.inbox,
    ...summarize(),
  });
});

app.post('/api/upload', upload.array('files'), async (req, res) => {
  const meta = JSON.parse(req.body.meta || '{}'); // { namaFile: lastModified }
  const zips = [], loose = [];
  for (const f of req.files || []) {
    const name = fixName(f.originalname);
    if (/\.zip$/i.test(name)) zips.push({ path: f.path, name }); else loose.push({ path: f.path, name, lastModified: meta[name] });
  }
  res.json({ ok: true, zips: zips.length, loose: loose.length });
  // Proses di latar belakang; dashboard memantau lewat /api/state.
  for (const z of zips) await importer.importZip(z.path, z.name);
  if (loose.length) await importer.importLoose(loose, (req.body.looseName || '').trim() || undefined);
  if (store.state.settings.autoStart !== false && drive.isAuthed()) worker.start();
  if (store.state.settings.autoLocal) local.enqueuePending();
});

app.post('/api/inbox/scan', async (req, res) => {
  try {
    const ids = await importer.scanInbox();
    res.json({ ok: true, imported: ids.length });
    if (store.state.settings.autoLocal) local.enqueuePending();
    if (store.state.settings.autoStart !== false && drive.isAuthed()) worker.start();
  }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- impor dari backup lokal iPhone (semua chat sekaligus) ----------
app.get('/api/backups', (req, res) => {
  try { res.json({ roots: iosbackup.backupRoots(), backups: iosbackup.listBackups() }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/backups/import', async (req, res) => {
  const dir = String(req.body.dir || '');
  if (!iosbackup.listBackups().some(b => b.dir === dir)) return res.status(400).json({ error: 'Folder backup tidak dikenali.' });
  if (iosbackup.progress.running) return res.status(400).json({ error: 'Impor dari backup sedang berjalan.' });
  res.json({ ok: true });
  await iosbackup.importFromBackup(dir, { includeStatus: !!req.body.includeStatus });
  if (store.state.settings.autoLocal) local.enqueuePending();
  if (store.state.settings.autoStart !== false && drive.isAuthed()) worker.start();
});
app.post('/api/backups/redirect', (req, res) => {
  try { res.json({ ok: true, ...iosbackup.redirectBackupFolder(String(req.body.target || '').trim()) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/backups/root', (req, res) => {
  const d = String(req.body.dir || '').trim();
  if (d && !fs.existsSync(d)) return res.status(400).json({ error: 'Folder tidak ditemukan.' });
  store.state.settings.backupRoot = d || null; store.save(); res.json({ ok: true });
});

app.post('/api/credentials', (req, res) => {
  try { drive.saveCredentials(req.body.text); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/auth/login', (req, res) => {
  try { res.redirect(drive.authUrl()); } catch (e) { res.status(400).send(e.message); }
});
app.get('/oauth2callback', async (req, res) => {
  if (req.query.error) return res.redirect('/?auth=' + encodeURIComponent(req.query.error));
  try { await drive.handleCallback(req.query.code); accountCache.at = 0; res.redirect('/?auth=ok'); }
  catch (e) { res.status(400).send('Login gagal: ' + e.message); }
});
app.post('/auth/logout', (req, res) => { worker.pause(); drive.logout(); accountCache = { at: 0, data: null }; res.json({ ok: true }); });

app.post('/api/settings', (req, res) => {
  const { mode, autoStart, autoLocal, localDir } = req.body;
  if (typeof autoLocal === 'boolean') store.state.settings.autoLocal = autoLocal;
  if (typeof localDir === 'string') {
    const d = localDir.trim();
    if (d && !path.isAbsolute(d)) return res.status(400).json({ error: 'Folder harus berupa path lengkap, mis. D:\\Backup WhatsApp' });
    try { if (d) fs.mkdirSync(d, { recursive: true }); } catch (e) { return res.status(400).json({ error: 'Folder tidak bisa dibuat: ' + e.message }); }
    store.state.settings.localDir = d || null;
  }
  if (mode && ['normal', 'media-dulu'].includes(mode)) store.state.settings.mode = mode;
  if (typeof autoStart === 'boolean') store.state.settings.autoStart = autoStart;
  store.save();
  res.json({ ok: true, settings: store.state.settings });
});

app.post('/api/local/start', (req, res) => { local.enqueuePending(); res.json({ ok: true }); });
app.post('/api/imports/:id/local', (req, res) => {
  const imp = getImp(req, res); if (!imp) return;
  local.enqueue([imp.id]); res.json({ ok: true });
});

app.post('/api/worker/start', (req, res) => res.json({ ok: worker.start(), status: worker.status.message }));
app.post('/api/worker/pause', (req, res) => { worker.pause(); res.json({ ok: true }); });

const getImp = (req, res) => {
  const imp = store.state.imports[req.params.id];
  if (!imp) res.status(404).json({ error: 'Impor tidak ditemukan' });
  return imp;
};

app.post('/api/imports/:id/rename', (req, res) => {
  const imp = getImp(req, res); if (!imp) return;
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Nama kosong' });
  if (imp.files.some(f => f.driveId || f.session)) return res.status(400).json({ error: 'Sudah mulai diunggah; nama folder tidak bisa diganti lagi.' });
  imp.chatName = name; store.save(); res.json({ ok: true });
});

app.post('/api/imports/:id/retry', (req, res) => {
  const imp = getImp(req, res); if (!imp) return;
  for (const f of imp.files) if (f.state === 'gagal') { f.state = 'menunggu'; f.error = null; }
  imp.status = 'mengunggah'; imp.verifyRuns = 0; store.save();
  worker.start(); res.json({ ok: true });
});

app.post('/api/imports/:id/verify', async (req, res) => {
  const imp = getImp(req, res); if (!imp) return;
  try { await worker.reverify(imp); res.json({ ok: true, verify: imp.verify, status: imp.status }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Hapus salinan lokal sementara (hanya untuk impor yang sudah terverifikasi). Tidak menyentuh Drive.
app.post('/api/imports/:id/cleanup', (req, res) => {
  const imp = getImp(req, res); if (!imp) return;
  if (imp.status !== 'terverifikasi' && !(imp.local && imp.local.status === 'terverifikasi')) return res.status(400).json({ error: 'Hanya bisa setelah terverifikasi (di Drive atau di laptop).' });
  fs.rmSync(path.join(store.dirs.staging, imp.id), { recursive: true, force: true });
  res.json({ ok: true });
});

// Hapus entri dari daftar (dan file lokalnya). File yang sudah di Drive TIDAK dihapus.
app.delete('/api/imports/:id', (req, res) => {
  const imp = getImp(req, res); if (!imp) return;
  if (imp.status === 'mengunggah' && !worker.status.paused) return res.status(400).json({ error: 'Jeda upload dulu.' });
  fs.rmSync(path.join(store.dirs.staging, imp.id), { recursive: true, force: true });
  delete store.state.imports[imp.id]; store.save(); res.json({ ok: true });
});

app.post('/api/targets', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Nama chat kosong' });
  store.state.targets = store.state.targets.filter(t => t.name !== name);
  store.state.targets.push({ name, size: String(req.body.size || '').trim() });
  store.save(); res.json({ ok: true });
});
app.delete('/api/targets/:name', (req, res) => {
  store.state.targets = store.state.targets.filter(t => t.name !== req.params.name);
  store.save(); res.json({ ok: true });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  WA Backup Drive berjalan di  http://localhost:${PORT}\n  (Tekan Ctrl+C untuk berhenti. Upload yang belum selesai akan dilanjutkan saat dibuka lagi.)\n`);
  if (drive.isAuthed() && Object.values(store.state.imports).some(i => ['siap', 'mengunggah'].includes(i.status)) && store.state.settings.autoStart !== false) {
    console.log('  Melanjutkan upload yang tertunda…');
    worker.start();
  }
});
