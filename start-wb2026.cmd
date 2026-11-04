@echo off
rem Publication of seller-wms under /wb2026/ (Apache :80 proxies /wb2026/ -> 127.0.0.1:3100/wb2026/)
cd /d "%~dp0"
set BASE_PATH=/wb2026/
set PORT=3100
set DATA_DIR=./data-local
set BACKUP_DIR=D:\full\backups\seller-wms-daily
if /i "%1"=="build" (
  call npx vite build --config web/vite.config.ts || exit /b 1
  call npx vite build --config tsd/vite.config.ts || exit /b 1
)
npm start >> server.log 2>&1
