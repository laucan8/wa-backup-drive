// Antrean upload: beberapa jalur paralel, lanjut otomatis bila koneksi putus, lalu verifikasi per impor.
const path = require('path');
const fs = require('fs');
const store = require('./state');
const drive = require('./drive');

const LANES = Number(process.env.UPLOAD_LANES || 3);
const status = { running: false, paused: true, message: 'Belum dimulai', current: {}, lastError: null, waitingNetwork: false };
const taken = new Set();
const attempts = new Map();
let lanesActive = 0;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isMedia = f => f.kind !== 'teks';
const key = (imp, f) => `${imp.id}/${f.local || f.src || f.name}`;

function pendingFiles() {
  const out = [];
  const imps = Object.values(store.state.imports)
    .filter(i => ['siap', 'mengunggah'].includes(i.status) && !i.onHold)
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const imp of imps) for (const f of imp.files) {
    if ((f.state === 'menunggu' || f.state === 'mengunggah') && !taken.has(key(imp, f))) out.push({ imp, f });
  }
  if (store.state.settings.mode === 'media-dulu') {
    // Foto/video terbesar dulu supaya ruang iPhone cepat bisa dibebaskan; teks terakhir.
    out.sort((a, b) => (isMedia(b.f) - isMedia(a.f)) || (b.f.size - a.f.size));
  } else {
    out.sort((a, b) => (a.imp.createdAt - b.imp.createdAt) || String(a.f.month).localeCompare(String(b.f.month)) || a.f.name.localeCompare(b.f.name));
  }
  return out;
}

function nextJob() {
  const j = pendingFiles()[0];
  if (j) taken.add(key(j.imp, j.f));
  return j;
}

function nameVariant(name, n) {
  const ext = path.extname(name);
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

async function uploadOne(imp, f) {
  imp.status = 'mengunggah';
  f.state = 'mengunggah';
  const parts = [store.state.settings.rootName, imp.chatName, ...(f.month ? [f.month] : [])];
  const parentId = await drive.ensureFolderPath(parts);
  const localPath = require('./local').sourcePath(imp, f);
  if (!localPath) throw Object.assign(new Error('File lokal hilang (staging, backup iPhone & salinan laptop tidak ditemukan).'), { permanent: true });
  if (!f.md5) { f.md5 = await require('./importer').md5File(localPath); store.save(); }

  if (!f.session && !f.uploadName) {
    // Cegah duplikat: kalau file identik sudah ada (mis. ekspor ulang chat yang sama), cukup tautkan.
    let candidate = f.name, n = 1;
    for (;;) {
      const existing = await drive.findChild(parentId, candidate);
      const same = existing.find(e => +e.size === f.size && (!e.md5Checksum || e.md5Checksum === f.md5));
      if (same) { f.driveId = same.id; f.uploaded = f.size; f.state = 'terunggah'; f.duplicate = true; return; }
      if (!existing.length) break;
      candidate = nameVariant(f.name, ++n);
    }
    f.uploadName = candidate;
  }

  status.current[key(imp, f)] = { chat: imp.chatName, name: f.name, size: f.size };
  const meta = await drive.resumableUpload(localPath, f.uploadName || f.name, parentId, f,
    (bytes, session) => { f.uploaded = bytes; f.session = session; store.save(); },
    () => status.paused);
  f.driveId = meta.id;
  f.uploaded = f.size;
  f.session = null;
  f.state = 'terunggah';
  f.error = null;
}

function finishedImports() {
  return Object.values(store.state.imports).filter(i =>
    ['siap', 'mengunggah'].includes(i.status) && i.files.length &&
    i.files.every(f => f.state === 'terunggah' || f.state === 'gagal'));
}

async function verifyImport(imp) {
  imp.status = 'memverifikasi'; store.save();
  let driveCount = 0, driveBytes = 0;
  const mismatches = [];
  for (const f of imp.files) {
    const meta = f.driveId ? await drive.getFile(f.driveId) : null;
    const ok = meta && !meta.trashed && +meta.size === f.size && (!meta.md5Checksum || meta.md5Checksum === f.md5);
    if (meta && !meta.trashed) { driveCount++; driveBytes += +meta.size || 0; }
    if (!ok) {
      mismatches.push(f.name);
      if (f.state !== 'gagal') { f.state = 'menunggu'; f.driveId = null; f.session = null; f.uploadName = null; f.uploaded = 0; }
    }
  }
  const localBytes = imp.files.reduce((s, f) => s + f.size, 0);
  imp.verify = {
    at: Date.now(), localCount: imp.files.length, driveCount, localBytes, driveBytes,
    mismatches: mismatches.slice(0, 50), ok: mismatches.length === 0 && driveCount === imp.files.length && driveBytes === localBytes,
  };
  imp.verifyRuns = (imp.verifyRuns || 0) + 1;
  if (imp.verify.ok) imp.status = 'terverifikasi';
  else if (imp.files.some(f => f.state === 'gagal') || imp.verifyRuns >= 3) imp.status = 'perlu-tindakan';
  else imp.status = 'mengunggah'; // file yang tidak cocok sudah dikembalikan ke antrean
  store.save();
}

function classify(e) {
  if (e.paused) return 'paused';
  if (e.fatal) return 'fatal';
  if (e.retry) return 'retry';
  if (e.permanent) return 'permanent';
  if (e instanceof drive.HttpError) {
    if (e.quota && e.status === 403 && /storageQuota/i.test(e.body)) return 'quota';
    if (e.status === 401) return 'fatal';
    if (e.status === 429 || e.status >= 500 || (e.status === 403 && /rate|limit/i.test(e.body))) return 'retry';
    return 'permanent';
  }
  if (/invalid_grant/i.test(e.message)) return 'fatal';
  return 'network'; // fetch failed, ECONNRESET, ETIMEDOUT, ENOTFOUND, ...
}

async function lane() {
  lanesActive++;
  try {
    while (!status.paused) {
      const job = nextJob();
      if (!job) {
        const fin = finishedImports();
        if (!fin.length) {
          if (taken.size > 0) { await sleep(1000); continue; } // jalur lain masih bekerja / menunggu koneksi
          break;
        }
        for (const imp of fin) {
          if (!['siap', 'mengunggah'].includes(imp.status)) continue; // sudah diambil jalur lain
          await verifyImport(imp).catch(e => { status.lastError = e.message; imp.status = 'perlu-tindakan'; });
        }
        continue;
      }
      const { imp, f } = job;
      const k = key(imp, f);
      try {
        await uploadOne(imp, f);
        attempts.delete(k);
        status.waitingNetwork = false;
      } catch (e) {
        const kind = classify(e);
        const n = (attempts.get(k) || 0) + 1;
        attempts.set(k, n);
        if (kind === 'paused') { /* biarkan, dilanjutkan nanti */ }
        else if (kind === 'fatal') { status.paused = true; status.message = 'Sesi Google berakhir — silakan login ulang, lalu klik Mulai.'; status.lastError = e.message; }
        else if (kind === 'quota') { status.paused = true; status.message = 'Ruang Google Drive penuh. Kosongkan ruang lalu klik Mulai.'; status.lastError = e.message; }
        else if (kind === 'permanent' || (kind === 'retry' && n > 8)) { f.state = 'gagal'; f.error = e.message; status.lastError = `${f.name}: ${e.message}`; }
        else {
          const wait = Math.min(60, 2 ** Math.min(n, 6)) * 1000;
          if (kind === 'network') { status.waitingNetwork = true; status.message = `Koneksi terputus — mencoba lagi otomatis dalam ${wait / 1000} detik…`; }
          status.lastError = e.message;
          delete status.current[k];
          store.save();
          await sleep(wait); // file tetap "dipegang" jalur ini selama menunggu, lalu dilepas di finally
          continue;
        }
      } finally {
        delete status.current[k];
        taken.delete(k);
        store.save();
      }
    }
  } finally {
    lanesActive--;
    if (lanesActive === 0) {
      status.running = false;
      if (!status.paused) { status.paused = true; status.message = 'Selesai — semua antrean sudah diproses.'; }
    }
  }
}

function start() {
  if (!drive.isAuthed()) { status.message = 'Login Google dulu.'; return false; }
  status.paused = false;
  status.message = 'Mengunggah…';
  drive.forgetCheckedFolders();
  if (!status.running) {
    status.running = true;
    for (let i = 0; i < LANES; i++) lane().catch(e => { status.lastError = e.message; });
  } else {
    // Tambah jalur bila sebagian sudah berhenti.
    for (let i = lanesActive; i < LANES; i++) lane().catch(e => { status.lastError = e.message; });
  }
  return true;
}

function pause() {
  status.paused = true;
  status.message = 'Dijeda — klik Mulai untuk melanjutkan (upload diteruskan dari byte terakhir).';
}

async function reverify(imp) {
  imp.verifyRuns = 0;
  await verifyImport(imp);
  if (imp.status === 'mengunggah') start();
}

module.exports = { start, pause, status, reverify, verifyImport };
