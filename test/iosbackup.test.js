// Uji impor dari backup iPhone tiruan (struktur Manifest.db + ChatStorage.sqlite meniru WhatsApp iOS).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wabd-ios-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.INBOX_DIR = path.join(tmp, 'inbox');
process.env.LOCAL_BACKUP_DIR = path.join(tmp, 'Backup WhatsApp');

const { DatabaseSync } = require('node:sqlite');
const DOMAIN = 'AppDomainGroup-group.net.whatsapp.WhatsApp.shared';
const sha1 = s => crypto.createHash('sha1').update(s).digest('hex');
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const appleSec = iso => Date.parse(iso) / 1000 - 978307200;

function buildBackup(root, { encrypted = false } = {}) {
  const dir = path.join(root, '00008110-TESTUDID');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Info.plist'), '<plist><dict><key>Device Name</key><string>iPhone Rengga</string><key>Product Version</key><string>18.2</string><key>Last Backup Date</key><date>2026-12-08T15:00:00Z</date></dict></plist>');
  fs.writeFileSync(path.join(dir, 'Manifest.plist'), Buffer.from(encrypted
    ? '62706c6973743030d30102030405085b4973456e63727970746564584c6f636b646f776e5756657273696f6e09d106075a4465766963654e616d6551785431302e30080f1b242c2d303b3d0000000000000101000000000000000900000000000000000000000000000042'
    : '62706c6973743030d30102030405065c4261636b75704b65794261675b4973456e637279707465645756657273696f6e426162085431302e30080f1c283033340000000000000101000000000000000700000000000000000000000000000039', 'hex'));

  const files = [];
  const put = (rel, data) => {
    const id = sha1(`${DOMAIN}-${rel}`);
    fs.mkdirSync(path.join(dir, id.slice(0, 2)), { recursive: true });
    fs.writeFileSync(path.join(dir, id.slice(0, 2), id), data);
    files.push([id, DOMAIN, rel]);
    return data;
  };

  // ChatStorage.sqlite
  const chatPath = path.join(tmp, 'ChatStorage.sqlite');
  fs.rmSync(chatPath, { force: true });
  const c = new DatabaseSync(chatPath);
  c.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZCONTACTJID TEXT, ZPARTNERNAME TEXT, ZSESSIONTYPE INTEGER);
    CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZMESSAGEDATE REAL, ZISFROMME INTEGER, ZTEXT TEXT, ZFROMJID TEXT, ZPUSHNAME TEXT, ZGROUPMEMBER INTEGER, ZMESSAGETYPE INTEGER, ZMEDIAITEM INTEGER);
    CREATE TABLE ZWAMEDIAITEM (Z_PK INTEGER PRIMARY KEY, ZMESSAGE INTEGER, ZMEDIALOCALPATH TEXT, ZTITLE TEXT, ZFILESIZE INTEGER);
    CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID TEXT, ZCONTACTNAME TEXT, ZFIRSTNAME TEXT);
    CREATE TABLE ZWAPROFILEPUSHNAME (Z_PK INTEGER PRIMARY KEY, ZJID TEXT, ZPUSHNAME TEXT);`);
  c.exec(`INSERT INTO ZWACHATSESSION VALUES (1,'628111@s.whatsapp.net','Ibu',0),(2,'12036@g.us','Keluarga Besar',1),(3,'status@broadcast','Status',3);
    INSERT INTO ZWAGROUPMEMBER VALUES (1,'628222@s.whatsapp.net','Adik',NULL);`);
  const ins = c.prepare('INSERT INTO ZWAMESSAGE VALUES (?,?,?,?,?,?,?,?,?,?)');
  const mi = c.prepare('INSERT INTO ZWAMEDIAITEM VALUES (?,?,?,?,?)');
  ins.run(1, 1, appleSec('2024-01-05T03:22:33Z'), 0, 'halo nak', '628111@s.whatsapp.net', null, null, 0, null);
  ins.run(2, 1, appleSec('2024-01-05T03:23:00Z'), 1, null, null, null, null, 1, 1);
  mi.run(1, 2, 'Media/628111@s.whatsapp.net/a/b/aaaa-1111.jpg', null, 0);
  ins.run(3, 1, appleSec('2024-02-14T01:00:00Z'), 0, null, '628111@s.whatsapp.net', null, null, 2, 2);
  mi.run(2, 3, 'Media/628111@s.whatsapp.net/c/d/bbbb-2222.mp4', null, 0);
  ins.run(4, 1, appleSec('2024-02-15T01:00:00Z'), 0, null, '628111@s.whatsapp.net', null, null, 1, 3);
  mi.run(3, 4, 'Media/628111@s.whatsapp.net/e/f/never-downloaded.jpg', null, 0); // tidak ada di backup
  ins.run(5, 2, appleSec('2024-03-01T02:00:00Z'), 0, null, '12036@g.us', null, 1, 8, 4);
  mi.run(4, 5, '/Media/12036@g.us/1/2/cccc.pdf', 'Laporan Keuangan', 0); // path diawali "/"
  ins.run(6, 2, appleSec('2024-03-01T02:01:00Z'), 1, 'sudah dibaca', null, null, null, 0, null);
  ins.run(7, 3, appleSec('2024-03-02T02:01:00Z'), 0, null, null, null, null, 1, 5);
  mi.run(5, 7, 'Media/status@broadcast/x.jpg', null, 0);
  c.close();

  put('ChatStorage.sqlite', fs.readFileSync(chatPath));
  const photo = put('Message/Media/628111@s.whatsapp.net/a/b/aaaa-1111.jpg', crypto.randomBytes(30000));
  const video = put('Message/Media/628111@s.whatsapp.net/c/d/bbbb-2222.mp4', crypto.randomBytes(90000));
  const pdf = put('Message/Media/12036@g.us/1/2/cccc.pdf', crypto.randomBytes(5000));
  put('Message/Media/status@broadcast/x.jpg', crypto.randomBytes(100));

  const m = new DatabaseSync(path.join(dir, 'Manifest.db'));
  m.exec('CREATE TABLE Files (fileID TEXT PRIMARY KEY, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB)');
  const fi = m.prepare('INSERT INTO Files VALUES (?,?,?,1,NULL)');
  for (const f of files) fi.run(...f);
  m.prepare("INSERT INTO Files VALUES ('dir1', ?, 'Message/Media', 2, NULL)").run(DOMAIN);
  m.close();
  return { dir, photo, video, pdf };
}

test('impor semua chat dari backup iPhone lalu salin ke laptop', async () => {
  const root = path.join(tmp, 'Backup');
  const fx = buildBackup(root);
  const store = require('../lib/state');
  store.state.settings.backupRoot = root;
  const ios = require('../lib/iosbackup');
  const local = require('../lib/local');

  const list = ios.listBackups();
  assert.equal(list.length, 1);
  assert.equal(list[0].deviceName, 'iPhone Rengga');
  assert.equal(list[0].encrypted, false);

  const ids = await ios.importFromBackup(fx.dir);
  assert.equal(ios.progress.error, null);
  const imps = ids.map(id => store.state.imports[id]);
  const byName = n => imps.find(i => i.chatName === n);
  assert.ok(byName('_Database WhatsApp'));
  assert.ok(!byName('Status'), 'status tidak diimpor secara default');

  const ibu = byName('Ibu');
  assert.equal(ibu.stats.messages, 4);
  assert.equal(ibu.stats.missing, 1);
  assert.deepEqual([...new Set(ibu.files.map(f => f.month))].sort(), ['2024-01', '2024-02']);
  const vid = ibu.files.find(f => f.kind === 'video');
  assert.ok(vid.src && !vid.local, 'media dirujuk langsung dari backup, tidak disalin ke staging');

  const grp = byName('Keluarga Besar');
  const doc = grp.files.find(f => f.kind === 'dokumen');
  assert.match(doc.name, /Laporan Keuangan\.pdf$/);
  const tr = fs.readFileSync(path.join(store.dirs.staging, grp.id, 'percakapan-2024-03.txt'), 'utf8');
  assert.match(tr, /Adik: <lampiran: .*Laporan Keuangan\.pdf>/);
  assert.match(tr, /Saya: sudah dibaca/);

  local.enqueue(ids);
  await new Promise(r => { const t = setInterval(() => { if (!local.status.running) { clearInterval(t); r(); } }, 50); });
  for (const i of imps) assert.equal(store.state.imports[i.id].local.status, 'terverifikasi', i.chatName);
  const dest = path.join(process.env.LOCAL_BACKUP_DIR, 'Ibu', '2024-02');
  const vidFile = fs.readdirSync(dest).find(n => n.endsWith('.mp4'));
  assert.equal(md5(fs.readFileSync(path.join(dest, vidFile))), md5(fx.video));
  assert.ok(fs.existsSync(path.join(process.env.LOCAL_BACKUP_DIR, '_Database WhatsApp', 'ChatStorage.sqlite')));
  store.saveNow();
});

test('backup terenkripsi terdeteksi', () => {
  const ios = require('../lib/iosbackup');
  const enc = Buffer.from('62706c6973743030d30102030405085b4973456e63727970746564584c6f636b646f776e5756657273696f6e09d106075a4465766963654e616d6551785431302e30080f1b242c2d303b3d0000000000000101000000000000000900000000000000000000000000000042', 'hex');
  assert.equal(ios.isEncryptedBinaryPlist(enc), true);
});
