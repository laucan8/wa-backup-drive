@echo off
title WA Backup Drive
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js belum terpasang. Unduh versi LTS di https://nodejs.org lalu jalankan file ini lagi.
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo PERINGATAN: Node.js versi lama. Fitur "impor dari backup iPhone" butuh Node.js 22.13+ / 24 LTS dari https://nodejs.org
)
if not exist node_modules (
  echo Memasang dependensi pertama kali...
  call npm install --omit=dev
)
start "" http://localhost:3000
node server.js
pause
