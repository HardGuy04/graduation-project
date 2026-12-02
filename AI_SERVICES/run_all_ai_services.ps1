<#
.SYNOPSIS
    Chay dong thoi ca 2 module AI cua MediCare Hub trong MOT cua so terminal.

.DESCRIPTION
    1) RECOMMEND_SYSTEM   -> http://127.0.0.1:8000  (CDSS + /internal/chatbot)
    2) AI_SERVICE_chatbot -> http://127.0.0.1:8001  (chatbot don lap)

    Script tu tao virtualenv + cai dat dependencies neu chua co,
    sau do khoi dong ca hai bang Uvicorn (foreground, log gop vao 1 cua so).

.PARAMETER PortRecommend
    Cong cua RECOMMEND_SYSTEM (mac dinh 8000 - dung khi backend tro toi).

.PARAMETER PortChatbot
    Cong cua AI_SERVICE_chatbot (mac dinh 8001).

.EXAMPLE
    .\run_all_ai_services.ps1
#>
[CmdletBinding()]
param(
    [int]$PortRecommend = 8000,
    [int]$PortChatbot = 8001,
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

$Root      = $PSScriptRoot
$Recommend = Join-Path $Root 'RECOMMEND_SYSTEM'
$Chatbot   = Join-Path $Root 'AI_SERVICE_chatbot\AI_SERVICE'

function Write-Banner {
    Write-Host ''
    Write-Host '====================================================================' -ForegroundColor Cyan
    Write-Host '  AI SERVICES - MediCare Hub' -ForegroundColor Cyan
    Write-Host '====================================================================' -ForegroundColor Cyan
}

function Test-PortInUse([int]$Port) {
    return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

# --------------------------------------------------------------------------
# 1. Chuan bi moi truong
# --------------------------------------------------------------------------
Write-Banner

foreach ($svc in @(
    @{ Name = 'RECOMMEND_SYSTEM';   Dir = $Recommend; Port = $PortRecommend },
    @{ Name = 'AI_SERVICE_chatbot'; Dir = $Chatbot;   Port = $PortChatbot }
)) {
    if (-not (Test-Path $svc.Dir)) {
        Write-Host "[LOI] Khong tim thay thu muc: $($svc.Dir)" -ForegroundColor Red
        exit 1
    }

    $venvPy = Join-Path $svc.Dir '.venv\Scripts\python.exe'

    if (-not (Test-Path $venvPy)) {
        Write-Host "[SETUP] Tao virtualenv cho $($svc.Name)..." -ForegroundColor Yellow
        Push-Location $svc.Dir
        try {
            & python -m venv .venv
            if ($LASTEXITCODE -ne 0) { throw 'Khong tao duoc virtualenv' }
        } finally { Pop-Location }
    }

    if (-not $SkipInstall) {
        Write-Host "[SETUP] Cai dat dependencies cho $($svc.Name)..." -ForegroundColor Yellow
        & $venvPy -m pip install --quiet --upgrade pip
        & $venvPy -m pip install --quiet -r (Join-Path $svc.Dir 'requirements.txt')
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[LOI] Cai dat dependencies that bai cho $($svc.Name)" -ForegroundColor Red
            exit 1
        }
    }

    if (Test-PortInUse $svc.Port) {
        Write-Host "[CANH BAO] Port $($svc.Port) da co tien trinh khac chay. Hay dong no truoc." -ForegroundColor Yellow
    }
}

# --------------------------------------------------------------------------
# 2. Khoi dong ca hai service (foreground, log gop)
# --------------------------------------------------------------------------
Write-Banner
Write-Host "  RECOMMEND_SYSTEM   -> http://127.0.0.1:$PortRecommend" -ForegroundColor Green
Write-Host "  AI_SERVICE_chatbot -> http://127.0.0.1:$PortChatbot" -ForegroundColor Green
Write-Host ''
Write-Host '  Nhan Ctrl+C de dung ca hai.' -ForegroundColor DarkGray
Write-Host ''

$jobs = @()

$jobs += Start-Job -Name 'RECOMMEND_SYSTEM' -ScriptBlock {
    param($dir, $port)
    Set-Location $dir
    $env:PYTHONIOENCODING = 'utf-8'
    & '.\.venv\Scripts\python.exe' -m uvicorn main:app --host 127.0.0.1 --port $port 2>&1
} -ArgumentList $Recommend, $PortRecommend

$jobs += Start-Job -Name 'AI_SERVICE_chatbot' -ScriptBlock {
    param($dir, $port)
    Set-Location $dir
    $env:PYTHONIOENCODING = 'utf-8'
    & '.\.venv\Scripts\python.exe' -m uvicorn main:app --host 127.0.0.1 --port $port 2>&1
} -ArgumentList $Chatbot, $PortChatbot

try {
    while ($true) {
        foreach ($job in $jobs) {
            $out = Receive-Job -Job $job -ErrorAction SilentlyContinue
            foreach ($line in $out) {
                $tag = $job.Name.PadRight(19)
                Write-Host "[$tag] $line"
            }
        }
        $done = @($jobs | Where-Object { $_.State -notin @('Running', 'NotStarted') })
        if ($done.Count -gt 0) { break }
        Start-Sleep -Milliseconds 700
    }

    Write-Host ''
    Write-Host 'Mot trong hai service da ket thuc.' -ForegroundColor Yellow
    foreach ($job in $jobs) {
        Write-Host ("  {0}: {1}" -f $job.Name, $job.State) -ForegroundColor Yellow
    }
}
finally {
    Write-Host ''
    Write-Host '[STOP] Dang tat ca hai AI service...' -ForegroundColor Cyan
    $jobs | Stop-Job -ErrorAction SilentlyContinue
    $jobs | Remove-Job -Force -ErrorAction SilentlyContinue
    Write-Host '[STOP] Da dung ca hai AI service.' -ForegroundColor Cyan
}
