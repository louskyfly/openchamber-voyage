param(
  [string]$InDir = "",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Get-OpenChamberPort {
  $settingsPath = Join-Path $env:USERPROFILE ".config\openchamber\settings.json"
  if (Test-Path $settingsPath) {
    try {
      $settings = Get-Content $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($settings.desktopLocalPort) { return [int]$settings.desktopLocalPort }
    } catch { }
  }
  return 57123
}

if (-not $InDir) {
  $root = Join-Path $env:USERPROFILE "OneDrive"
  if (-not (Test-Path $root)) { $root = Join-Path $env:USERPROFILE "Documents" }
  $InDir = Join-Path $root "Voyage"
}

$file = Get-ChildItem -Path $InDir -Filter "prompts-voyage-*.json" -File -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if (-not $file) {
  Write-Host "Aucun fichier prompts-voyage-*.json trouve dans $InDir." -ForegroundColor Yellow
  exit 0
}

$payload = Get-Content $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
$prompts = @($payload.prompts)
if ($prompts.Count -eq 0) {
  Write-Host "Le fichier ne contient aucun prompt." -ForegroundColor Yellow
  exit 0
}

$port = Get-OpenChamberPort
$base = "http://127.0.0.1:$port"
$queued = 0
$failed = 0

foreach ($prompt in $prompts) {
  $sessionId = [string]$prompt.sessionId
  $directory = [string]$prompt.directory
  $text = [string]$prompt.text
  $model = $prompt.model
  $agent = [string]$prompt.agent

  if (-not $sessionId -or -not $directory -or -not $text.Trim()) {
    Write-Warning "Prompt incomplet ignore ($($prompt.title))."
    $failed++
    continue
  }
  if (-not $model -or -not $model.providerID -or -not $model.modelID) {
    Write-Warning "Modele manquant pour '$($prompt.title)' : relance Partir pour regenerer l'instantane."
    $failed++
    continue
  }

  $sendConfig = [ordered]@{
    providerID = [string]$model.providerID
    modelID    = [string]$model.modelID
  }
  if ($model.variant) { $sendConfig.variant = [string]$model.variant }
  if ($agent) { $sendConfig.agent = $agent }

  $body = [ordered]@{
    directory = $directory
    item      = [ordered]@{
      content    = $text
      text       = $text
      sendConfig = $sendConfig
    }
  }

  if ($DryRun) {
    Write-Host ("[dry-run] {0} -> {1} ({2})" -f $prompt.title, $sessionId, $text.Length)
    $queued++
    continue
  }

  try {
    $json = $body | ConvertTo-Json -Depth 8
    Invoke-RestMethod -Uri "$base/api/message-queue/sessions/$sessionId/items" \
      -Method Post -ContentType "application/json; charset=utf-8" \
      -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 30 | Out-Null
    Write-Host "En attente d'envoi : $($prompt.title)" -ForegroundColor Green
    $queued++
  } catch {
    Write-Warning "Echec pour '$($prompt.title)' : $($_.Exception.Message)"
    $failed++
  }
}

if (-not $DryRun -and $queued -gt 0) {
  $sentDir = Join-Path $InDir "sent"
  New-Item -ItemType Directory -Force -Path $sentDir | Out-Null
  $stamp = Get-Date -Format "yyyy-MM-dd-HHmmss"
  $target = Join-Path $sentDir ("{0}-sent-{1}.json" -f $file.BaseName, $stamp)
  Move-Item -LiteralPath $file.FullName -Destination $target -Force
  Write-Host ""
  Write-Host "Fichier archive : $target"
}

Write-Host ""
Write-Host ("Termine : {0} prompt(s) en file d'attente, {1} echec(s)." -f $queued, $failed)
if ($queued -gt 0 -and -not $DryRun) {
  Write-Host "Ouvre OpenChamber : les prompts partiront quand chaque discussion sera libre."
}
