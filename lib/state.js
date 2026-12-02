// Penyimpanan status lokal (data/state.json). Ditulis atomik supaya aman bila aplikasi mati mendadak.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const dirs = {
  data: DATA_DIR,
  incoming: path.join(DATA_DIR, 'incoming'), // file yang diunggah lewat browser
  staging: path.join(DATA_DIR, 'staging'),   // hasil ekstrak per impor
  inbox: process.env.INBOX_DIR || path.join(ROOT, 'inbox'), // taruh .zip besar langsung di sini
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

const DEFAULT = {
  version: 1,
  imports: {},          // id -> impor (satu file .zip / satu batch media lepas)
  folders: {},          // "Backup WhatsApp/Nama/2024-01" -> id folder Drive
  targets: [],          // daftar chat di iPhone yang ingin di-backup (diisi manual)
  settings: { mode: 'normal', rootName: 'Backup WhatsApp', autoStart: true },
};

let state;
function load() {
  try {
    state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state = { ...structuredClone(DEFAULT), ...state, settings: { ...DEFAULT.settings, ...(state.settings || {}) } };
  } catch {
    state = structuredClone(DEFAULT);
  }
  return state;
}

let timer = null;
function saveNow() {
  clearTimeout(timer); timer = null;
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}
function save() {
  if (!timer) timer = setTimeout(saveNow, 400);
}

load();
module.exports = { get state() { return state; }, save, saveNow, dirs, ROOT, DATA_DIR };
