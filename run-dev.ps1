# Launches Kehys RAW in desktop mode (Tauri v2 + Rust + WebGL2)
$ErrorActionPreference = "Stop"

# Ensure portable Node.js and Rust Cargo are on PATH
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:USERPROFILE\.local\node;$env:PATH"

Write-Host "Starting Kehys RAW..." -ForegroundColor Yellow
npm run tauri dev
