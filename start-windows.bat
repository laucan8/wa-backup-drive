@echo off
title WA Backup Drive
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js belum terpasang. Unduh versi LTS di https://nodejs.org lalu jalankan file ini lagi.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Memasang dependensi pertama kali...
  call npm install --omit=dev
)
start "" http://localhost:3000
node server.js
pause
