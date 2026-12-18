param([int]$AgentId, [int]$WrapperId, [int]$DesktopId)
$ErrorActionPreference = 'Stop'
$root = 'C:\Users\cagat\Desktop\Buddy\wall-e'
$rel = Join-Path $root 'tauri-app\src-tauri\target\release'
$exe = Join-Path $rel 'loq-desktop.exe'
$oldExe = Join-Path $rel 'loq-desktop.old.exe'
$logFile = Join-Path $root 'tauri-app\scripts\reload.log'

try {
  Set-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Waiting for reply ($AgentId, $WrapperId) to finish."
  foreach ($waitPid in @($AgentId, $WrapperId)) {
    if ($waitPid -gt 0) {
      $p = Get-Process -Id $waitPid -ErrorAction SilentlyContinue
      if ($p) { [void]$p.WaitForExit(900000) }
    }
  }
  Start-Sleep -Seconds 2
  if ($DesktopId -gt 0) {
    Stop-Process -Id $DesktopId -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
  }
  if (Test-Path $oldExe) {
    Remove-Item -LiteralPath $oldExe -Force -ErrorAction SilentlyContinue
  }
  $oldDll = Join-Path $rel 'WebView2Loader.old.dll'
  if (Test-Path $oldDll) {
    Remove-Item -LiteralPath $oldDll -Force -ErrorAction SilentlyContinue
  }
  $proc = Start-Process -FilePath $exe -WorkingDirectory $root -PassThru
  Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Relaunched loq-desktop pid=$($proc.Id)."
  exit 0
} catch {
  Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) ERROR: $($_.Exception.Message)"
  exit 1
}
