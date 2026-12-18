@echo off
cd /d "%~dp0"
set "TAURI_EXE=%~dp0tauri-app\src-tauri\target\release\loq-desktop.exe"
if exist "%TAURI_EXE%" (
  start "" "%TAURI_EXE%" %*
) else (
  call .\node_modules\.bin\electron.cmd . %*
)
