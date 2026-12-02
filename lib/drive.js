// Google Drive: OAuth (akun Google Anda sendiri) + REST v3 + upload resumable yang bisa dilanjutkan.
const fs = require('fs');
const path = require('path');
const { OAuth2Client } = require('google-auth-library');
const store = require('./state');

const SCOPES = ['https://www.googleapis.com/auth/drive.file']; // hanya file yang dibuat aplikasi ini
const API = process.env.DRIVE_API_BASE || 'https://www.googleapis.com/drive/v3';
const UPLOAD = process.env.DRIVE_UPLOAD_BASE || 'https://www.googleapis.com/upload/drive/v3/files';
const CHUNK = Number(process.env.UPLOAD_CHUNK_BYTES) || 8 * 1024 * 1024; // kelipatan 256 KiB, sesuai syarat Google
const TOKEN_FILE = path.join(store.DATA_DIR, 'token.json');
const CRED_FILES = [path.join(store.DATA_DIR, 'credentials.json'), path.join(store.ROOT, 'credentials.json')];

let client = null;
let port = 3000;

function setPort(p) { port = p; client = null; }

function readCredentials() {
  for (const f of CRED_FILES) {
    if (fs.existsSync(f)) {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const c = j.installed || j.web;
      if (!c || !c.client_id) throw new Error(`${f} bukan file OAuth client yang valid.`);
      return c;
    }
  }
  return null;
}

function saveCredentials(text) {
  const j = JSON.parse(text);
  const c = j.installed || j.web;
  if (!c || !c.client_id || !c.client_secret) throw new Error('File JSON bukan OAuth client ID (harus berisi "installed" atau "web" dengan client_id & client_secret).');
  fs.writeFileSync(CRED_FILES[0], JSON.stringify(j, null, 2));
  client = null;
}

function getClient() {
  if (client) return client;
  const c = readCredentials();
  if (!c) return null;
  client = new OAuth2Client(c.client_id, c.client_secret, `http://localhost:${port}/oauth2callback`);
  if (fs.existsSync(TOKEN_FILE)) client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')));
  client.on('tokens', t => {
    const old = fs.existsSync(TOKEN_FILE) ? JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')) : {};
    fs.writeFileSync(TOKEN_FILE, JSON.stringify({ ...old, ...t }, null, 2));
  });
  return client;
}

function authUrl() {
  const c = getClient();
  if (!c) throw new Error('credentials.json belum ada.');
  return c.generateAuthUrl({
    access_type: 'offline', prompt: 'consent', scope: SCOPES,
    ...(process.env.GOOGLE_ACCOUNT ? { login_hint: process.env.GOOGLE_ACCOUNT } : {}),
  });
}

async function handleCallback(code) {
  const c = getClient();
  const { tokens } = await c.getToken(code);
  c.setCredentials(tokens);
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
}

function logout() {
  fs.rmSync(TOKEN_FILE, { force: true });
  client = null;
}

function isAuthed() {
  const c = getClient();
  return !!(c && c.credentials && (c.credentials.refresh_token || c.credentials.access_token));
}

async function token() {
  const c = getClient();
  if (!c) throw Object.assign(new Error('Belum login Google.'), { fatal: true });
  const { token: t } = await c.getAccessToken();
  return t;
}

class HttpError extends Error {
  constructor(status, body) {
    super(`Google Drive HTTP ${status}: ${String(body).slice(0, 300)}`);
    this.status = status; this.body = body;
    this.quota = /storageQuotaExceeded|quotaExceeded/i.test(body);
  }
}

async function api(method, url, { json, query, headers = {}, body } = {}) {
  const u = new URL(url.startsWith('http') ? url : API + url);
  if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  const h = { Authorization: `Bearer ${await token()}`, ...headers };
  if (json) h['Content-Type'] = 'application/json; charset=UTF-8';
  const r = await fetch(u, { method, headers: h, body: json ? JSON.stringify(json) : body });
  const text = await r.text();
  if (!r.ok) throw new HttpError(r.status, text);
  return text ? JSON.parse(text) : {};
}

const q = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const FOLDER = 'application/vnd.google-apps.folder';

async function about() {
  return api('GET', '/about', { query: { fields: 'user(displayName,emailAddress),storageQuota' } });
}

async function findChild(parentId, name, mime) {
  const cond = [`name = '${q(name)}'`, `'${parentId}' in parents`, 'trashed = false'];
  if (mime) cond.push(`mimeType = '${mime}'`);
  const r = await api('GET', '/files', { query: { q: cond.join(' and '), fields: 'files(id,name,size,md5Checksum,mimeType)', pageSize: '50' } });
  return r.files || [];
}

async function getFile(id) {
  try { return await api('GET', `/files/${id}`, { query: { fields: 'id,name,size,md5Checksum,trashed,parents' } }); }
  catch (e) { if (e.status === 404) return null; throw e; }
}

// Pastikan folder "A/B/C" ada; id disimpan di state supaya tidak dicari ulang.
// Dikunci (serial) supaya beberapa jalur upload paralel tidak membuat folder kembar.
const checkedThisRun = new Set();
let folderLock = Promise.resolve();
function ensureFolderPath(parts) {
  const run = folderLock.then(() => ensureFolderPathInner(parts));
  folderLock = run.catch(() => {});
  return run;
}
function forgetCheckedFolders() { checkedThisRun.clear(); }
async function ensureFolderPathInner(parts) {
  let parent = 'root', key = '';
  for (const raw of parts) {
    const name = raw.replace(/[\/\\]/g, '-').trim().slice(0, 120) || '_';
    key = key ? `${key}/${name}` : name;
    let id = store.state.folders[key];
    if (id && !checkedThisRun.has(key)) {
      const f = await getFile(id);
      if (!f || f.trashed) id = null; else checkedThisRun.add(key);
    }
    if (!id) {
      const found = await findChild(parent, name, FOLDER);
      id = found[0] ? found[0].id : (await api('POST', '/files', { json: { name, mimeType: FOLDER, parents: [parent] }, query: { fields: 'id' } })).id;
      store.state.folders[key] = id; store.save();
      checkedThisRun.add(key);
    }
    parent = id;
  }
  return parent;
}

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', '3gp': 'video/3gpp',
  opus: 'audio/ogg', ogg: 'audio/ogg', m4a: 'audio/mp4', mp3: 'audio/mpeg', aac: 'audio/aac', wav: 'audio/wav',
  pdf: 'application/pdf', txt: 'text/plain', vcf: 'text/vcard', zip: 'application/zip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const mimeOf = n => MIME[(n.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

async function startSession(name, parentId, size) {
  const r = await fetch(`${UPLOAD}?uploadType=resumable&fields=id,name,size,md5Checksum`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeOf(name), 'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify({ name, parents: [parentId] }),
  });
  if (!r.ok) throw new HttpError(r.status, await r.text());
  return r.headers.get('location');
}

// Tanya Google sudah sampai byte ke berapa. Kembalikan {offset} atau {done: fileMeta} atau {expired:true}.
async function queryOffset(session, size) {
  const r = await fetch(session, { method: 'PUT', headers: { Authorization: `Bearer ${await token()}`, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' } });
  if (r.status === 200 || r.status === 201) return { done: await r.json() };
  if (r.status === 308) {
    const range = r.headers.get('range');
    return { offset: range ? +range.split('-')[1] + 1 : 0 };
  }
  if (r.status === 404 || r.status === 410) return { expired: true };
  throw new HttpError(r.status, await r.text());
}

/**
 * Upload resumable. file: {session, uploaded}. Memanggil onProgress(bytes, session) setelah tiap potongan.
 * Kesalahan jaringan dilempar ke pemanggil; pemanggil cukup memanggil ulang -> lanjut dari offset terakhir.
 */
async function resumableUpload(localPath, name, parentId, file, onProgress, shouldStop) {
  const size = fs.statSync(localPath).size;
  let offset = 0;
  if (file.session) {
    const st = await queryOffset(file.session, size);
    if (st.done) return st.done;
    if (st.expired) file.session = null; else offset = st.offset;
  }
  if (!file.session) { file.session = await startSession(name, parentId, size); offset = 0; onProgress(0, file.session); }

  const fd = fs.openSync(localPath, 'r');
  try {
    if (size === 0) {
      const r = await fetch(file.session, { method: 'PUT', headers: { Authorization: `Bearer ${await token()}`, 'Content-Range': 'bytes */0', 'Content-Length': '0' } });
      if (r.ok) return r.json();
      throw new HttpError(r.status, await r.text());
    }
    while (offset < size) {
      if (shouldStop && shouldStop()) throw Object.assign(new Error('dijeda'), { paused: true });
      const len = Math.min(CHUNK, size - offset);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, offset);
      const r = await fetch(file.session, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${await token()}`, 'Content-Length': String(len), 'Content-Range': `bytes ${offset}-${offset + len - 1}/${size}` },
        body: buf,
      });
      if (r.status === 200 || r.status === 201) { onProgress(size, file.session); return r.json(); }
      if (r.status === 308) {
        const range = r.headers.get('range');
        offset = range ? +range.split('-')[1] + 1 : 0;
        onProgress(offset, file.session);
        continue;
      }
      if (r.status === 404 || r.status === 410) { file.session = null; throw Object.assign(new Error('Sesi upload kedaluwarsa, mengulang file.'), { retry: true }); }
      throw new HttpError(r.status, await r.text());
    }
    const st = await queryOffset(file.session, size);
    if (st.done) return st.done;
    throw Object.assign(new Error('Upload belum dikonfirmasi Google, mencoba lagi.'), { retry: true });
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = {
  setPort, readCredentials, saveCredentials, authUrl, handleCallback, logout, isAuthed,
  about, findChild, getFile, ensureFolderPath, forgetCheckedFolders, resumableUpload, HttpError, TOKEN_FILE,
};
