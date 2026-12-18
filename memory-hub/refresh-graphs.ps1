$ErrorActionPreference = 'Stop'
$env:Path = "$env:Path;C:\Users\cagat\AppData\Roaming\Python\Python313\Scripts"
$graphsDir = 'C:\Users\cagat\Desktop\Buddy\wall-e\memory-hub\graphs'
New-Item -ItemType Directory -Force $graphsDir | Out-Null

Push-Location 'C:\Users\cagat\Desktop\Buddy\wall-e\tauri-app'
graphify update . --no-cluster --force
Copy-Item 'C:\Users\cagat\Desktop\Buddy\wall-e\tauri-app\graphify-out\graph.json' (Join-Path $graphsDir 'loq-desktop.json') -Force
Pop-Location

Push-Location 'C:\Users\cagat\Desktop\Project\LOQ\backend'
graphify update app --no-cluster --force
Copy-Item 'C:\Users\cagat\Desktop\Project\LOQ\backend\app\graphify-out\graph.json' (Join-Path $graphsDir 'loq-engine.json') -Force
Pop-Location

Write-Output 'Graphs refreshed successfully.'
