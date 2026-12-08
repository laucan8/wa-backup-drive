// UI WA Backup Drive (tanpa framework). Memantau /api/state tiap 2 detik.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = b => {
  b = +b || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
  return (i ? b.toFixed(b < 10 ? 2 : 1) : b).toString().replace('.', ',') + ' ' + u[i];
};
const STATUS = {
  'mengekstrak': ['run', 'Mengekstrak…'], 'siap': ['', 'Siap diunggah'], 'mengunggah': ['run', 'Mengunggah'],
  'memverifikasi': ['run', 'Memverifikasi'], 'terverifikasi': ['ok', '✓ Terverifikasi'], 'perlu-tindakan': ['bad', 'Perlu tindakan'], 'gagal': ['bad', 'Gagal'],
};
const KIND = { foto: 'Foto', video: 'Video', audio: 'Audio', dokumen: 'Dokumen', stiker: 'Stiker', teks: 'Teks' };
let S = null;

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { alert(j.error || 'Terjadi kesalahan'); throw new Error(j.error); }
  return j;
}

// ---------- tab ----------
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === b.dataset.tab));
});
const goTab = id => document.querySelector(`nav button[data-tab="${id}"]`).click();

// ---------- render ----------
function render() {
  const s = S, t = s.totals;
  $('#tChats').textContent = t.chats;
  $('#tTotal').textContent = fmt(t.total);
  $('#tUp').textContent = fmt(t.uploaded);
  $('#tUpBar').style.width = t.total ? (t.uploaded / t.total * 100).toFixed(1) + '%' : 0;
  $('#tFree').textContent = fmt(t.freeable);
  $('#tPend').textContent = fmt(t.pendingMedia);
  $('#tLocal').textContent = fmt(t.localBytes);
  const L = s.local;
  $('#lMsg').textContent = L.running ? L.message : (L.message || '—');
  $('#lDir').textContent = L.dir;
  $('#lDefault').textContent = L.defaultDir;
  $('#lCur').textContent = L.current ? 'Sedang: ' + L.current : '';
  $('#lErr').textContent = L.lastError ? 'Error terakhir: ' + L.lastError : '';
  $('#btnLocal').disabled = L.running;
  if (document.activeElement !== $('#localDir')) $('#localDir').value = s.settings.localDir || '';
  $('#autoLocal').checked = !!s.settings.autoLocal;

  // akun
  const a = s.account;
  $('#acct').innerHTML = !s.authed ? '<span class="err">Belum login Google</span>'
    : a && a.email ? `Login: <b>${esc(a.email)}</b>${a.quota && a.quota.limit ? ` · Drive terpakai ${fmt(a.quota.usage)} dari ${fmt(a.quota.limit)}` : ''}`
    : esc(a && a.error || '');
  const wrongAcct = s.expectedAccount && a && a.email && a.email.toLowerCase() !== s.expectedAccount.toLowerCase();

  const ban = $('#setupBanner');
  const msgs = [];
  if (!s.hasCredentials) msgs.push('Langkah 1: unggah kredensial Google (OAuth client JSON) di tab <a href="#" data-go="setel">Pengaturan</a>.');
  else if (!s.authed) msgs.push('Langkah 2: <a href="/auth/login">Login dengan Google</a>.');
  if (wrongAcct) msgs.push(`Anda login sebagai <b>${esc(a.email)}</b>, bukan <b>${esc(s.expectedAccount)}</b>. Logout lalu login ulang dengan akun yang benar.`);
  ban.innerHTML = msgs.join('<br>'); ban.classList.toggle('hidden', !msgs.length);
  ban.querySelectorAll('[data-go]').forEach(x => x.onclick = e => { e.preventDefault(); goTab(x.dataset.go); });

  // worker
  const w = s.worker;
  $('#wMsg').textContent = w.message;
  $('#wQueue').textContent = `Antrean: ${s.queue.waiting} file (${fmt(s.queue.waitingBytes)})` + (s.queue.failed ? ` · ${s.queue.failed} gagal` : '');
  $('#wErr').textContent = w.lastError && !w.paused ? 'Info terakhir: ' + w.lastError : (w.lastError && s.queue.failed ? 'Error terakhir: ' + w.lastError : '');
  $('#wCur').textContent = w.current.length ? 'Sedang: ' + w.current.map(c => `${c.chat} › ${c.name} (${fmt(c.size)})`).join(' | ') : '';
  $('#btnStart').disabled = !s.authed || (!w.paused);
  $('#btnPause').disabled = w.paused;
  if (document.activeElement !== $('#mode')) $('#mode').value = s.settings.mode;
  $('#autoStart').checked = s.settings.autoStart !== false;

  // chat
  $('#chatList').innerHTML = s.chats.length ? s.chats.map(chatHtml).join('') : '<p class="note">Belum ada. Buka tab <b>Impor file</b> dan seret file .zip hasil Export Chat.</p>';

  // target
  $('#targets tbody').innerHTML = s.targets.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.size || '—')}</td>
    <td>${x.state === 'terverifikasi' ? '<span class="pill ok">✓ Sudah</span>' : x.state === 'laptop' ? '<span class="pill ok">✓ Di laptop (belum Drive)</span>' : x.state === 'proses' ? '<span class="pill run">Sedang diproses</span>' : '<span class="pill warn">Belum</span>'}</td>
    <td><button data-deltarget="${esc(x.name)}">Hapus</button></td></tr>`).join('') || '<tr><td colspan="4" class="note">Belum ada daftar.</td></tr>';
  $('#targetsTotal').textContent = s.targets.length ? `Ukuran chat yang belum diekspor (perkiraan dari input Anda): ${fmt(t.targetsNotStarted)}` : '';

  // aman dihapus
  const safe = s.chats.filter(c => c.verified && !c.warnings);
  const risky = s.chats.filter(c => c.verified && c.warnings);
  $('#safeList').innerHTML =
    (safe.length ? `<h3>Aman dihapus mediannya</h3><table><tr><th>Chat</th><th>Media di Drive</th><th>Periode</th></tr>${safe.map(c => `<tr><td>${esc(c.name)}</td><td>${fmt(c.freeable)}</td><td>${period(c)}</td></tr>`).join('')}</table>` : '<p class="note">Belum ada chat yang terverifikasi tanpa peringatan.</p>') +
    (risky.length ? `<h3>Terverifikasi, tetapi ada media yang tidak ikut diekspor — hapus hanya media pada periode di atas</h3><table><tr><th>Chat</th><th>Periode yang ter-backup</th><th>Catatan</th></tr>${risky.map(c => `<tr><td>${esc(c.name)}</td><td>${period(c)}</td><td class="small">Media lebih lama/yang "omitted" masih hanya ada di iPhone.</td></tr>`).join('')}</table>` : '');

  const lonly = s.chats.filter(c => !c.verified && c.localVerified && c.localBytes);
  $('#localOnlyList').innerHTML = lonly.length ? `<h3>Hanya tersimpan di laptop (belum di Drive)</h3>
    <div class="banner warn">Backup ini baru <b>satu salinan</b> di laptop. Kalau laptop rusak/hilang, data ikut hilang. Sebaiknya hapus dari iPhone setelah ada salinan kedua (Google Drive atau disk eksternal). Bila tetap ingin menghapus sekarang, mulailah dari video terbesar dan pastikan file di folder laptop bisa dibuka.</div>
    <table><tr><th>Chat</th><th>Media di laptop</th><th>Periode</th><th>Peringatan</th></tr>${lonly.map(c => `<tr><td>${esc(c.name)}</td><td>${fmt(c.localFreeable)}</td><td>${period(c)}</td><td class="small">${c.warnings ? '⚠ ada media tidak ikut ekspor' : '—'}</td></tr>`).join('')}</table>` : '';

  const ip = s.iosImport;
  $('#iosProg').innerHTML = ip.running ? `<b>Membaca backup…</b> ${ip.done}/${ip.total} chat — ${esc(ip.message)}` : ip.message ? (ip.error ? `<span class="err">${esc(ip.message)}</span>` : esc(ip.message)) : '';

  const cs = $('#credStatus');
  cs.innerHTML = s.hasCredentials ? '<span class="pill ok">✓ Kredensial tersimpan</span>' : '<span class="pill warn">Belum ada kredensial</span>';
  $('#authStatus').innerHTML = s.authed ? `<span class="pill ok">✓ Sudah login</span> ${a && a.email ? esc(a.email) : ''}` : '<span class="pill warn">Belum login</span>';
  $('#inboxPath').textContent = s.inbox;
}

function period(c) {
  const ds = c.imports.map(i => i.stats || {}).filter(x => x.firstDate);
  if (!ds.length) { const m = c.imports.flatMap(i => i.months).sort(); return m.length ? `${m[0]} s/d ${m[m.length - 1]}` : '—'; }
  return `${ds.map(x => x.firstDate).sort()[0]} s/d ${ds.map(x => x.lastDate).sort().pop()}`;
}

function chatHtml(c) {
  const kinds = Object.entries(c.byKind).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${KIND[k] || k} ${fmt(v)}`).join(' · ');
  const allOk = c.verified;
  return `<div class="chat">
    <div class="top"><span class="name">${esc(c.name)}</span>
      <span class="pill ${allOk ? 'ok' : ''}">${allOk ? '✓ Semua terverifikasi' : 'Belum lengkap'}</span>
      ${c.warnings ? '<span class="pill warn">⚠ ada media tidak ikut ekspor</span>' : ''}
      <span class="small">${fmt(c.total)} · ${kinds}</span></div>
    ${c.imports.map(i => impHtml(i)).join('')}
  </div>`;
}

function impHtml(i) {
  const [cls, label] = STATUS[i.status] || ['', i.status];
  const pct = i.total ? Math.floor(i.uploaded / i.total * 100) : 0;
  const st = i.stats || {};
  const v = i.verify;
  return `<div class="imp">
    <span class="pill ${cls}">${label}${i.status === 'mengekstrak' ? ' ' + (i.progress || 0) + '%' : ''}</span>
    <b>${esc(i.sourceName)}</b> · ${i.count} file · ${fmt(i.total)} · terunggah ${pct}%
    ${st.messages ? `<div class="small">${st.messages} pesan · ${st.firstDate} s/d ${st.lastDate} · ${i.months.length} bulan</div>` : ''}
    ${v ? `<div class="small">Verifikasi ${new Date(v.at).toLocaleString('id-ID')}: lokal ${v.localCount} file / ${fmt(v.localBytes)} — Drive ${v.driveCount} file / ${fmt(v.driveBytes)} ${v.ok ? '✓ cocok (jumlah, ukuran &amp; MD5)' : '✗ tidak cocok' + (v.mismatches.length ? ': ' + esc(v.mismatches.slice(0, 5).join(', ')) : '')}</div>` : ''}
    ${i.local ? `<div class="small">💻 Laptop: ${i.local.status === 'terverifikasi' ? `<b style="color:var(--good)">✓ tersalin &amp; MD5 cocok</b> (${fmt(i.local.bytes)})` : i.local.status === 'menyalin' ? `menyalin ${i.local.done}/${i.local.total}…` : `<span class="err">gagal${i.local.error ? ': ' + esc(i.local.error) : ''}${(i.local.mismatches || []).length ? ': ' + esc(i.local.mismatches.slice(0, 5).join(', ')) : ''}</span>`}</div>` : ''}
    ${i.error ? `<div class="err small">${esc(i.error)}</div>` : ''}
    ${i.warnings.map(w => `<div class="warnbox small">⚠ ${esc(w)}</div>`).join('')}
    ${i.failed.length ? `<div class="err small">Gagal: ${i.failed.map(f => esc(f.name) + ' — ' + esc(f.error)).join('<br>')}</div>` : ''}
    <div class="actions">
      ${['siap'].includes(i.status) && i.uploaded === 0 ? `<button data-rename="${i.id}">Ganti nama folder</button>` : ''}
      ${['perlu-tindakan'].includes(i.status) ? `<button data-retry="${i.id}">Coba lagi yang gagal</button>` : ''}
      ${['terverifikasi', 'perlu-tindakan'].includes(i.status) ? `<button data-verify="${i.id}">Verifikasi ulang</button>` : ''}
      ${['siap', 'mengunggah', 'terverifikasi', 'perlu-tindakan'].includes(i.status) && !(i.local && ['terverifikasi', 'menyalin'].includes(i.local.status)) ? `<button data-local="${i.id}">Simpan ke laptop</button>` : ''}
      ${(i.status === 'terverifikasi' || (i.local && i.local.status === 'terverifikasi')) && i.staged ? `<button data-cleanup="${i.id}">Bersihkan file sementara</button>` : ''}
      <button class="danger" data-del="${i.id}">Hapus dari daftar</button>
    </div></div>`;
}

// ---------- aksi ----------
document.addEventListener('click', async e => {
  const d = e.target.dataset || {};
  if (d.rename) { const n = prompt('Nama folder chat di Drive:'); if (n) { await api('POST', `/api/imports/${d.rename}/rename`, { name: n }); refresh(); } }
  if (d.local) { await api('POST', `/api/imports/${d.local}/local`); refresh(); }
  if (d.retry) { await api('POST', `/api/imports/${d.retry}/retry`); refresh(); }
  if (d.verify) { e.target.disabled = true; e.target.textContent = 'Memverifikasi…'; await api('POST', `/api/imports/${d.verify}/verify`).finally(refresh); }
  if (d.cleanup && confirm('Hapus file sementara (folder data/staging)? Backup di Google Drive dan di folder backup laptop TIDAK terpengaruh.')) { await api('POST', `/api/imports/${d.cleanup}/cleanup`); refresh(); }
  if (d.del && confirm('Hapus entri ini dari daftar beserta file lokal sementaranya? File yang sudah di Google Drive TIDAK dihapus.')) { await api('DELETE', `/api/imports/${d.del}`); refresh(); }
  if (d.deltarget) { await api('DELETE', `/api/targets/${encodeURIComponent(d.deltarget)}`); refresh(); }
});
$('#btnStart').onclick = async () => { const r = await api('POST', '/api/worker/start'); if (!r.ok) alert(r.status); refresh(); };
$('#btnPause').onclick = async () => { await api('POST', '/api/worker/pause'); refresh(); };
$('#mode').onchange = async e => { await api('POST', '/api/settings', { mode: e.target.value }); refresh(); };
$('#autoStart').onchange = async e => { await api('POST', '/api/settings', { autoStart: e.target.checked }); };
$('#btnLocal').onclick = async () => { await api('POST', '/api/local/start'); refresh(); };
$('#autoLocal').onchange = async e => { await api('POST', '/api/settings', { autoLocal: e.target.checked }); };
$('#localForm').onsubmit = async e => { e.preventDefault(); await api('POST', '/api/settings', { localDir: $('#localDir').value }); alert('Folder tujuan disimpan.'); refresh(); };
async function findBackups() {
  $('#backupList').textContent = 'Mencari…';
  const r = await api('GET', '/api/backups');
  $('#backupList').innerHTML = r.backups.length ? `<table><tr><th>iPhone</th><th>Backup terakhir</th><th>Enkripsi</th><th></th></tr>${r.backups.map(b => `<tr>
      <td>${esc(b.deviceName)} <span class="small">${esc(b.productType || '')} iOS ${esc(b.iosVersion || '?')}</span><br><code class="small">${esc(b.dir)}</code></td>
      <td>${esc(new Date(b.lastBackup).toLocaleString('id-ID'))}</td>
      <td>${b.encrypted ? '<span class="pill bad">Terenkripsi</span>' : '<span class="pill ok">Tidak</span>'}</td>
      <td>${b.encrypted ? '<span class="small">Matikan "Encrypt local backup" di Apple Devices lalu backup ulang</span>' : `<button class="primary" data-importbackup="${esc(b.dir)}">Impor semua chat WhatsApp</button>`}</td></tr>`).join('')}</table>`
    : `Belum ada backup di: ${r.roots.map(x => '<code>' + esc(x) + '</code>').join(', ')}`;
}
$('#btnFindBackups').onclick = findBackups;
$('#btnRedirect').onclick = async () => {
  const r = await api('POST', '/api/backups/redirect', { target: $('#redirTarget').value });
  alert(r.already ? `Sudah diarahkan: ${r.link} → ${r.target}` : `Beres. Backup iPhone berikutnya akan tersimpan di ${r.target}`);
};
$('#btnBackupRoot').onclick = async () => { await api('POST', '/api/backups/root', { dir: $('#backupRoot').value }); findBackups(); };
document.addEventListener('click', async e => {
  const dir = e.target.dataset && e.target.dataset.importbackup;
  if (!dir) return;
  if (!confirm('Impor semua chat WhatsApp dari backup ini? Backup iPhone tidak diubah.')) return;
  e.target.disabled = true;
  await api('POST', '/api/backups/import', { dir });
  refresh();
});
$('#btnLogout').onclick = async () => { await api('POST', '/auth/logout'); refresh(); };
$('#targetForm').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  await api('POST', '/api/targets', { name: f.get('name'), size: f.get('size') });
  e.target.reset(); refresh();
};
$('#credFile').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  await api('POST', '/api/credentials', { text: await file.text() });
  alert('Kredensial tersimpan. Lanjut: Login dengan Google.'); refresh();
};
$('#scanInbox').onclick = async () => {
  $('#scanRes').textContent = 'Memindai…';
  const r = await api('POST', '/api/inbox/scan');
  $('#scanRes').textContent = `${r.imported} zip diimpor.`; refresh();
};

// ---------- drag & drop ----------
const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => sendFiles([...e.dataTransfer.files]));
$('#pick').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = e => { sendFiles([...e.target.files]); e.target.value = ''; };
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); if (!drop.contains(e.target)) { goTab('impor'); sendFiles([...e.dataTransfer.files]); } });

function sendFiles(files) {
  if (!files.length) return;
  const fd = new FormData();
  const meta = {};
  for (const f of files) { fd.append('files', f, f.name); meta[f.name] = f.lastModified; }
  fd.append('meta', JSON.stringify(meta));
  fd.append('looseName', $('#looseName').value);
  const total = files.reduce((s, f) => s + f.size, 0);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/upload');
  xhr.upload.onprogress = e => { $('#uploadProg').textContent = `Menyalin ke aplikasi: ${fmt(e.loaded)} / ${fmt(total)} (${Math.floor(e.loaded / total * 100)}%)`; };
  xhr.onload = () => {
    $('#uploadProg').textContent = xhr.status === 200 ? `Selesai disalin (${files.length} file). Sedang diekstrak — lihat Dashboard.` : 'Gagal: ' + xhr.responseText;
    if (xhr.status === 200) setTimeout(() => goTab('dash'), 800);
    refresh();
  };
  xhr.onerror = () => { $('#uploadProg').textContent = 'Gagal menyalin file ke aplikasi (apakah server masih berjalan?).'; };
  xhr.send(fd);
}

// ---------- polling ----------
async function refresh() {
  try { S = await (await fetch('/api/state')).json(); render(); }
  catch { $('#wMsg').textContent = 'Server tidak merespons — apakah jendela terminal aplikasi masih terbuka?'; }
}
if (new URLSearchParams(location.search).get('auth')) history.replaceState(null, '', '/');
refresh();
setInterval(refresh, 2000);
