@echo off
cd /d "%~dp0"
node -e "const r = require('./src/remote'); r.start(); console.log('Wall-e Junior remote companion running on http://' + r.getLocalIp() + ':' + r.DEFAULT_PORT);"
pause
