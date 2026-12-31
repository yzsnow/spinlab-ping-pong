param(
  [ValidateSet('debug', 'release')]
  [string]$Variant = 'debug'
)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

Write-Host "==> [1/3] Building production Web/3D bundle & syncing Capacitor Android..." -ForegroundColor Cyan
pnpm build
npx.cmd cap sync android

if (-not $env:JAVA_HOME) {
  $studioJbr = "C:\Program Files\Android\Android Studio\jbr"
  if (Test-Path "$studioJbr\bin\java.exe") {
    $env:JAVA_HOME = $studioJbr
    $env:PATH = "$studioJbr\bin;$env:PATH"
    Write-Host "Auto-detected Android Studio JDK at $studioJbr" -ForegroundColor Green
  }
}

if (-not (Get-Command java -ErrorAction SilentlyContinue)) {
  Write-Warning "JDK 21 not detected on PATH. Open the 'android/' folder directly in Android Studio, or push to GitHub to trigger .github/workflows/build-android.yml for cloud APK/AAB compilation."
  exit 1
}

Set-Location android
if ($Variant -eq 'release') {
  Write-Host "==> [2/3] Assembling Release APK & Google Play AAB..." -ForegroundColor Cyan
  .\gradlew.bat assembleRelease bundleRelease
  Write-Host "==> [3/3] Release outputs ready under android\app\build\outputs\" -ForegroundColor Green
} else {
  Write-Host "==> [2/3] Assembling Debug APK..." -ForegroundColor Cyan
  .\gradlew.bat assembleDebug
  Write-Host "==> [3/3] APK ready: android\app\build\outputs\apk\debug\app-debug.apk" -ForegroundColor Green
}
