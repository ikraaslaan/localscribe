<#
.SYNOPSIS
    LocalScribe otomatik kurulum betigi.
    ggml-org/whisper.cpp Windows motorunu (bin/) ve ucretsiz GGML modellerini (models/) indirir.

.EXAMPLE
    .\scripts\setup.ps1
    .\scripts\setup.ps1 -Models tiny,base,small
    .\scripts\setup.ps1 -Cuda
#>
param(
    [string[]]$Models = @("tiny", "base", "small"),
    [switch]$Cuda
)

$ErrorActionPreference = "Stop"

$RootDir   = Split-Path -Parent $PSScriptRoot
$BinDir    = Join-Path $RootDir "bin"
$ModelsDir = Join-Path $RootDir "models"

New-Item -ItemType Directory -Force -Path $BinDir, $ModelsDir | Out-Null

Write-Host "=== LocalScribe Kurulumu ===" -ForegroundColor Cyan

# 1. whisper.cpp Windows ikili dosyasini indir (yoksa)
$existingBin = Get-ChildItem -Path $BinDir -Recurse -Filter "whisper-cli.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existingBin) {
    Write-Host "[OK] whisper-cli.exe zaten kurulu: $($existingBin.FullName)" -ForegroundColor Green
} else {
    Write-Host "[1/2] En guncel whisper.cpp Windows surumu kontrol ediliyor..." -ForegroundColor Yellow
    $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10" -Headers @{ "User-Agent" = "localscribe-setup" }

    $selectedRelease = $null
    $asset = $null
    foreach ($rel in $releases) {
        if (-not $rel.assets -or $rel.assets.Count -eq 0) { continue }
        if ($Cuda) {
            $candidate = $rel.assets | Where-Object { $_.name -match "cuda-12.*x64\.zip$" -or $_.name -match "cublas-12.*x64\.zip$" } | Select-Object -First 1
            if (-not $candidate) {
                $candidate = $rel.assets | Where-Object { $_.name -match "(cuda|cublas).*x64\.zip$" } | Select-Object -First 1
            }
        } else {
            $candidate = $rel.assets | Where-Object { $_.name -eq "whisper-bin-x64.zip" } | Select-Object -First 1
            if (-not $candidate) {
                $candidate = $rel.assets | Where-Object { $_.name -match "bin-x64\.zip$" -and $_.name -notmatch "(cuda|cublas)" } | Select-Object -First 1
            }
        }
        if ($candidate) {
            $selectedRelease = $rel
            $asset = $candidate
            break
        }
    }
    if (-not $asset) {
        throw "Uygun Windows x64 whisper.cpp arsivi bulunamadi."
    }
    Write-Host "      Bulunan surum: $($selectedRelease.tag_name) -> $($asset.name)"

    $zipPath = Join-Path $BinDir $asset.name
    Write-Host "      Indiriliyor: $($asset.name) ($([math]::Round($asset.size / 1MB, 1)) MB)..."
    curl.exe -fL --progress-bar -o $zipPath $asset.browser_download_url
    if ($LASTEXITCODE -ne 0) {
        throw "whisper.cpp indirilemedi (curl exit code: $LASTEXITCODE)"
    }

    Write-Host "      Arsiv cikartiliyor -> $BinDir"
    Expand-Archive -LiteralPath $zipPath -DestinationPath $BinDir -Force
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue

    $installedBin = Get-ChildItem -Path $BinDir -Recurse -Filter "whisper-cli.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($installedBin) {
        Write-Host "[OK] whisper.cpp kuruldu: $($installedBin.FullName)" -ForegroundColor Green
    } else {
        Write-Warning "Arsiv acildi ancak whisper-cli.exe bulunamadi. Lutfen bin/ klasorunu kontrol edin."
    }
}

# 2. Secilen GGML modellerini Hugging Face uzerinden indir
$ModelList = @()
foreach ($entry in $Models) {
    foreach ($part in ($entry -split ",")) {
        $trimmed = $part.Trim()
        if ($trimmed) { $ModelList += $trimmed }
    }
}

Write-Host "[2/2] Whisper GGML modelleri kontrol ediliyor ($($ModelList -join ', '))..." -ForegroundColor Yellow

foreach ($m in $ModelList) {
    $fileName = "ggml-$m.bin"
    $destPath = Join-Path $ModelsDir $fileName
    if ((Test-Path -LiteralPath $destPath) -and ((Get-Item -LiteralPath $destPath).Length -gt 1MB)) {
        $sizeMB = [math]::Round((Get-Item -LiteralPath $destPath).Length / 1MB, 1)
        Write-Host "[OK] $fileName zaten mevcut ($sizeMB MB)" -ForegroundColor Green
        continue
    }

    $url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$fileName"
    Write-Host "      Indiriliyor: $fileName ..."
    $partPath = "$destPath.part"
    curl.exe -fL --progress-bar -o $partPath $url
    if ($LASTEXITCODE -ne 0) {
        Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
        throw "$fileName indirilemedi (curl exit code: $LASTEXITCODE)"
    }
    Move-Item -LiteralPath $partPath -Destination $destPath -Force
    $sizeMB = [math]::Round((Get-Item -LiteralPath $destPath).Length / 1MB, 1)
    Write-Host "[OK] $fileName indirildi ($sizeMB MB)" -ForegroundColor Green
}

Write-Host ""
Write-Host "Kurulum tamamlandi! LocalScribe'i baslatmak icin:" -ForegroundColor Cyan
Write-Host "  go run ." -ForegroundColor White
