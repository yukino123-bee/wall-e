param([int]$AgentId, [int]$WrapperId, [int]$DesktopId)
$ErrorActionPreference = 'Stop'
$root = 'C:\Users\cagat\Desktop\Buddy\wall-e'
$exe = Join-Path $root 'tauri-app\src-tauri\target\release\loq-desktop.exe'
$logFile = Join-Path $root 'tauri-app\scripts\cutover.log'

try {
  Set-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Waiting for reply processes ($AgentId, $WrapperId) to finish."
  foreach ($waitPid in @($AgentId, $WrapperId)) {
    $p = Get-Process -Id $waitPid -ErrorAction SilentlyContinue
    if ($p) {
      [void]$p.WaitForExit(900000)
    }
  }

  Start-Sleep -Seconds 2

  $desktop = Get-Process -Id $DesktopId -ErrorAction SilentlyContinue
  if ($desktop -and $desktop.ProcessName -eq 'electron') {
    Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Stopping Electron instance $DesktopId."
    Stop-Process -Id $DesktopId -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
  }

  # Remove test db so the fresh Tauri instance imports the latest brain.json turn cleanly
  $dbBase = Join-Path $env:APPDATA 'Wall-e 2\loq.db'
  foreach ($f in @($dbBase, "$dbBase-wal", "$dbBase-shm")) {
    if (Test-Path $f) {
      Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
    }
  }

  Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Launching native Tauri LOQ: $exe"
  $proc = Start-Process -FilePath $exe -WorkingDirectory $root -PassThru

  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    try {
      $health = Invoke-RestMethod -Uri 'http://127.0.0.1:47821/api/health' -TimeoutSec 2
      if ($health.ok) {
        Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Verified native LOQ pid=$($proc.Id) healthy on port 47821."
        exit 0
      }
    } catch { }
  }
  Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) Launched pid=$($proc.Id), health endpoint did not reply within 20s."
  exit 0
} catch {
  Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) ERROR: $($_.Exception.Message)"
  exit 1
}
