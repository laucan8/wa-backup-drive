#!/bin/bash
# Klik dua kali di Finder untuk menjalankan WA Backup Drive.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js belum terpasang. Unduh versi LTS di https://nodejs.org (atau: brew install node), lalu jalankan lagi."
  read -n 1 -s -r -p "Tekan tombol apa saja untuk menutup..."
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "Memasang dependensi pertama kali..."
  npm install --omit=dev
fi
(sleep 2 && open "http://localhost:${PORT:-3000}") &
node server.js
