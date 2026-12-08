// Uji ujung-ke-ujung terhadap server Google Drive TIRUAN (lokal): impor zip -> upload resumable
// (koneksi sengaja diputus di tengah file besar) -> lanjut otomatis -> verifikasi -> dedupe ekspor ulang.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const yazl = require('yazl');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wabd-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
process.env.UPLOAD_CHUNK_BYTES = String(256 * 1024);
process.env.LOCAL_BACKUP_DIR = path.join(tmp, 'Backup WhatsApp');

// ---------- Drive tiruan ----------
const files = {};   // id -> {id,name,parents,mimeType,data}
const sessions = {}; // sid -> {name,parents,size,buf,received}
let nextId = 1, dropDone = false, chunkPuts = 0;
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const meta = f => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.data ? String(f.data.length) : undefined, md5Checksum: f.data ? md5(f.data) : undefined, trashed: false, parents: f.parents });

const mock = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const send = (code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(obj ? JSON.stringify(obj) : ''); };
    if (u.pathname === '/drive/v3/about') return send(200, { user: { emailAddress: 'uji@example.com', displayName: 'Uji' }, storageQuota: { limit: '5000000000000', usage: '1' } });
    if (u.pathname === '/drive/v3/files' && req.method === 'GET') {
      const q = u.searchParams.get('q');
      const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)[1].replace(/\\(.)/g, '$1');
      const parent = /'([^']+)' in parents/.exec(q)[1];
      return send(200, { files: Object.values(files).filter(f => f.name === name && f.parents.includes(parent)).map(meta) });
    }
    if (u.pathname === '/drive/v3/files' && req.method === 'POST') {
      const j = JSON.parse(body); const id = 'f' + nextId++;
      files[id] = { id, ...j }; return send(200, { id });
    }
    let m;
    if ((m = /^\/drive\/v3\/files\/(.+)$/.exec(u.pathname))) return files[m[1]] ? send(200, meta(files[m[1]])) : send(404, { error: 'notFound' });
    if (u.pathname === '/upload' && req.method === 'POST') {
      const j = JSON.parse(body); const sid = 's' + nextId++;
      const size = +req.headers['x-upload-content-length'];
      sessions[sid] = { ...j, size, buf: Buffer.alloc(size), received: 0 };
      return send(200, null, { Location: `http://127.0.0.1:${mock.address().port}/session/${sid}` });
    }
    if ((m = /^\/session\/(.+)$/.exec(u.pathname))) {
      const s = sessions[m[1]]; if (!s) return send(404, {});
      const cr = req.headers['content-range'];
      const finish = () => { const id = 'f' + nextId++; files[id] = { id, name: s.name, parents: s.parents, data: s.buf }; s.done = id; return send(200, meta(files[id])); };
      if (/^bytes \*\//.test(cr)) {
        if (s.done) return send(200, meta(files[s.done]));
        if (s.size === 0) return finish();
        return send(308, null, s.received ? { Range: `bytes=0-${s.received - 1}` } : {});
      }
      const [, a, b] = /bytes (\d+)-(\d+)\//.exec(cr);
      chunkPuts++;
      // Simulasi koneksi putus: sekali saja, di tengah file besar.
      if (!dropDone && s.size > 600 * 1024 && +a > 0) { dropDone = true; req.socket.destroy(); return; }
      body.copy(s.buf, +a); s.received = +b + 1;
      if (s.received >= s.size) return finish();
      return send(308, null, { Range: `bytes=0-${s.received - 1}` });
    }
    send(404, { error: 'unknown ' + req.method + ' ' + u.pathname });
  });
});

function makeZip(p, entries) {
  return new Promise(res => {
    const z = new yazl.ZipFile();
    for (const [n, d] of Object.entries(entries)) z.addBuffer(Buffer.isBuffer(d) ? d : Buffer.from(d), n);
    z.outputStream.pipe(fs.createWriteStream(p)).on('close', res);
    z.end();
  });
}

const waitFor = async (fn, ms = 20000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 50)); } };

test('impor -> upload (dengan putus koneksi) -> verifikasi -> dedupe', async () => {
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const port = mock.address().port;
  process.env.DRIVE_API_BASE = `http://127.0.0.1:${port}/drive/v3`;
  process.env.DRIVE_UPLOAD_BASE = `http://127.0.0.1:${port}/upload`;
  fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'credentials.json'), JSON.stringify({ installed: { client_id: 'x', client_secret: 'y' } }));
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'token.json'), JSON.stringify({ access_token: 'tok', refresh_token: 'r', expiry_date: Date.now() + 3600e3 }));

  const store = require('../lib/state');
  const importer = require('../lib/importer');
  const worker = require('../lib/worker');

  const bigVideo = crypto.randomBytes(1300 * 1024);
  const photo = crypto.randomBytes(40 * 1024);
  const chat = [
    '[05/01/24, 10.22.33] Budi: halo',
    '[05/01/24, 10.23.01] Budi: ‎<attached: 00000012-PHOTO-2024-01-05-10-23-01.jpg>',
    '[14/02/24, 08.01.00] Budi: ‎<attached: 00000013-VIDEO-2024-02-14-08-01-00.mp4>',
    '[15/02/24, 09.00.00] Budi: ‎image omitted',
  ].join('\n');
  const zipPath = path.join(tmp, 'WhatsApp Chat - Budi.zip');
  await makeZip(zipPath, { '_chat.txt': chat, '00000012-PHOTO-2024-01-05-10-23-01.jpg': photo, '00000013-VIDEO-2024-02-14-08-01-00.mp4': bigVideo });

  const imp = await importer.importZip(zipPath, 'WhatsApp Chat - Budi.zip');
  assert.equal(imp.status, 'siap', imp.error);
  assert.equal(imp.chatName, 'Budi');
  assert.equal(imp.stats.omitted, 1);
  assert.ok(imp.warnings.length >= 1, 'harus ada peringatan media omitted');
  // 2 media + _chat_ekspor + 2 transkrip bulanan
  assert.equal(imp.files.length, 5);

  store.state.settings.mode = 'media-dulu';
  assert.ok(worker.start());
  await waitFor(() => ['terverifikasi', 'perlu-tindakan'].includes(store.state.imports[imp.id].status), 60000);
  const done = store.state.imports[imp.id];
  assert.equal(done.status, 'terverifikasi', JSON.stringify(done.verify) + ' ' + worker.status.lastError);
  assert.ok(dropDone, 'koneksi harus sempat diputus');
  assert.equal(done.verify.driveCount, 5);
  assert.equal(done.verify.driveBytes, done.verify.localBytes);

  // Struktur folder: Backup WhatsApp/Budi/2024-02/<video>
  const byName = n => Object.values(files).find(f => f.name === n);
  const vid = byName('00000013-VIDEO-2024-02-14-08-01-00.mp4');
  assert.equal(md5(vid.data), md5(bigVideo));
  assert.equal(files[vid.parents[0]].name, '2024-02');
  assert.equal(files[files[vid.parents[0]].parents[0]].name, 'Budi');
  assert.equal(files[files[files[vid.parents[0]].parents[0]].parents[0]].name, 'Backup WhatsApp');
  assert.ok(byName('percakapan-2024-01.txt'));

  // Ekspor ulang chat yang sama: media identik tidak diunggah dua kali.
  const before = Object.values(files).filter(f => f.data).length;
  const zip2 = path.join(tmp, 'WhatsApp Chat - Budi (2).zip');
  await makeZip(zip2, { '_chat.txt': chat, '00000013-VIDEO-2024-02-14-08-01-00.mp4': bigVideo });
  const imp2 = await importer.importZip(zip2, 'WhatsApp Chat - Budi (2).zip');
  worker.start();
  await waitFor(() => store.state.imports[imp2.id].status === 'terverifikasi', 30000);
  const after = Object.values(files).filter(f => f.data).length;
  assert.ok(store.state.imports[imp2.id].files.find(f => f.name.endsWith('.mp4')).duplicate, 'video harus terdeteksi duplikat');
  assert.ok(after - before <= 1, 'media & transkrip identik tidak diunggah ulang');

  // Backup ke laptop: struktur folder + MD5, lalu staging dibersihkan dan sumber jatuh ke salinan laptop.
  const local = require('../lib/local');
  local.enqueue([imp.id]);
  await waitFor(() => store.state.imports[imp.id].local && ['terverifikasi', 'gagal'].includes(store.state.imports[imp.id].local.status));
  const L = store.state.imports[imp.id].local;
  assert.equal(L.status, 'terverifikasi', JSON.stringify(L));
  const vidLocal = path.join(process.env.LOCAL_BACKUP_DIR, 'Budi', '2024-02', '00000013-VIDEO-2024-02-14-08-01-00.mp4');
  assert.equal(md5(fs.readFileSync(vidLocal)), md5(bigVideo));
  assert.ok(fs.existsSync(path.join(process.env.LOCAL_BACKUP_DIR, 'Budi', '2024-01', 'percakapan-2024-01.txt')));
  fs.rmSync(path.join(store.dirs.staging, imp.id), { recursive: true, force: true });
  const vf = store.state.imports[imp.id].files.find(f => f.name.endsWith('.mp4'));
  assert.equal(local.sourcePath(store.state.imports[imp.id], vf), vidLocal);
  // Menyalin ulang tidak menggandakan file.
  local.enqueue([imp.id]);
  await waitFor(() => !local.status.running && store.state.imports[imp.id].local.status !== 'menyalin');
  assert.equal(fs.readdirSync(path.dirname(vidLocal)).length, 2); // video + transkrip bulan itu

  worker.pause();
  store.saveNow();
  mock.close();
});
