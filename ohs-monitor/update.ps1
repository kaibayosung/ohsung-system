# OHS 레벨러 모니터 - 한 줄 업데이트
#   수동:  powershell -ExecutionPolicy Bypass -File C:\ohs-monitor\update.ps1      (또는 update.bat 더블클릭)
#   자동:  monitor_app.py가 1분마다 -Auto 로 실행(간격: 사용자 환경변수 OHS_AUTO_UPDATE_SEC) (끄기: 사용자 환경변수 OHS_AUTO_UPDATE=0)
# 순서: GitHub에서 ohs-monitor 폴더만 받기 → 바뀐 게 없으면 끝 → 임시 폴더에서 문법·import 검사
#       → 현재 파일 백업 → 새 파일 복사 → restart.flag로 서버 재시작 → /health 버전 확인
#       → 실패하면 백업으로 되돌리고 다시 재시작
param([switch]$Auto, [switch]$Force, [switch]$NoRestart)

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }   # git 출력(커밋 제목) 한글 깨짐 방지
$Mon  = 'C:\ohs-monitor'
$Repo = 'C:\ohs-repo'
$Url  = 'https://github.com/kaibayosung/ohsung-system.git'
$Log  = Join-Path $Mon 'update.log'
$Lock = Join-Path $Mon 'update.lock'
$env:GIT_TERMINAL_PROMPT = '0'      # 자동 실행 중 로그인 창이 뜨지 않게
$env:GCM_INTERACTIVE = 'never'
# 자동 실행은 오래 떠 있던 start_monitor.bat 창의 PATH를 물려받으므로(나중에 설치한 프로그램은 안 보일 수 있음)
# → 레지스트리의 최신 PATH를 앞에 붙이고, 그래도 없으면 흔한 설치 위치에서 git.exe를 찾음(예방)
$env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path) | Where-Object { $_ }) -join ';'
$GitExe = (Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $GitExe) {
    foreach ($p in "$env:ProgramFiles\Git\cmd\git.exe", "${env:ProgramFiles(x86)}\Git\cmd\git.exe", "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe") {
        if ($p -and (Test-Path $p)) { $GitExe = $p; break }
    }
}
$Last = Join-Path $Mon 'update_last.txt'   # 매 실행 결과 한 줄(자동 업데이트가 도는지 /health 의 upd 로 확인)
$Res  = 'error'

function Say($m) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"
    Add-Content -Path $Log -Value $line -Encoding UTF8
    if (-not $Auto) { Write-Host $m }
}
function G { & $GitExe -c safe.directory=* -C $Repo @args 2>&1 }
function Health {
    try { Invoke-RestMethod -Uri 'http://127.0.0.1:8100/health' -TimeoutSec 4 } catch { $null }
}
function WaitVersion($want, $sec) {
    $end = (Get-Date).AddSeconds($sec)
    while ((Get-Date) -lt $end) {
        Start-Sleep -Seconds 2
        $h = Health
        if ($h -and $h.ok -and $h.v -eq $want) { return $true }
    }
    return $false
}

# 동시에 두 번 돌지 않게(10분 넘은 잠금은 무시)
if (Test-Path $Lock) {
    if (((Get-Date) - (Get-Item $Lock).LastWriteTime).TotalMinutes -lt 10) { if (-not $Auto) { Write-Host '이미 업데이트 중' }; exit 0 }
}
New-Item -ItemType File -Path $Lock -Force | Out-Null
if ((Test-Path $Log) -and (Get-Item $Log).Length -gt 1MB) { Move-Item $Log "$Log.old" -Force }
try {
    if (-not $GitExe) { $Res = 'no-git'; Say '실패: git을 찾을 수 없음(Git for Windows 설치 확인)'; exit 2 }

    # 1) 저장소 준비(처음 한 번): ohs-monitor 폴더만 받아오는 가벼운 복제
    if (-not (Test-Path (Join-Path $Repo '.git'))) {
        Say "저장소 처음 받기: $Repo"
        & $GitExe -c safe.directory=* clone -q --filter=blob:none --sparse $Url $Repo 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { $Res = 'clone-fail'; Say '실패: git clone (비공개 저장소면 set_git_token.ps1로 읽기 토큰 등록)'; exit 2 }
        G sparse-checkout set ohs-monitor | Out-Null
    }

    # 2) 최신 받기
    $o = G fetch -q origin main
    if ($LASTEXITCODE -ne 0) { $Res = 'fetch-fail'; Say "실패: git fetch - $o"; exit 2 }
    G reset -q --hard origin/main | Out-Null          # 이 폴더는 배포 전용(직접 수정 금지)
    $ver = ((G rev-parse --short=7 'HEAD:ohs-monitor') | Select-Object -First 1).ToString().Trim()
    $commit = ((G log -1 --format='%h %s' -- ohs-monitor) | Select-Object -First 1)
    $cur = ''
    if (Test-Path "$Mon\deployed.txt") { $cur = (Get-Content "$Mon\deployed.txt" -Raw).Trim() }
    if ($ver -eq $cur -and -not $Force) { $Res = "latest $ver"; if (-not $Auto) { Write-Host "이미 최신 ($ver)" }; exit 0 }
    $bad = ''
    if (Test-Path "$Mon\bad.txt") { $bad = (Get-Content "$Mon\bad.txt" -Raw).Trim() }
    if ($ver -eq $bad -and -not $Force) { $Res = "bad-skip $ver"; if (-not $Auto) { Write-Host "$ver 은 이전에 실패한 버전 - 고친 뒤 다시 push 하거나 -Force" }; exit 0 }
    Say "새 버전 발견: $cur -> $ver ($commit)"

    $src = Join-Path $Repo 'ohs-monitor'
    # 실행 중인 bat/vbs, 설치·DB설정 스크립트는 건드리지 않음
    $files = Get-ChildItem -Path $src -Recurse -File | Where-Object {
        $_.Extension -in '.py', '.html', '.js', '.css', '.txt', '.ps1', '.json', '.png', '.svg' -and
        $_.Name -notin 'set_db.ps1', 'install_ohs_monitor.ps1' -and $_.FullName -notmatch '__pycache__'
    }

    # 3) 임시 폴더에서 검사(문법 + import)
    $stage = Join-Path $Mon '_stage'
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($src.Length + 1)
        $dst = Join-Path $stage $rel
        New-Item -ItemType Directory -Path (Split-Path $dst) -Force | Out-Null
        Copy-Item $f.FullName $dst -Force
    }
    $reqNew = Join-Path $stage 'requirements.txt'
    $reqOld = Join-Path $Mon 'requirements.txt'
    if ((Test-Path $reqNew) -and (-not (Test-Path $reqOld) -or (Get-FileHash $reqNew).Hash -ne (Get-FileHash $reqOld).Hash)) {
        Say 'requirements.txt 변경 → pip install'
        & python -m pip install -q -r $reqNew 2>&1 | Out-Null
    }
    Push-Location $stage
    $env:OHS_AUTO_UPDATE = '0'
    $chk = & python -c "import py_compile,glob;[py_compile.compile(f,doraise=True) for f in glob.glob('*.py')];import monitor_app;print('IMPORT'+'_'+'OK')" 2>&1
    $rc = $LASTEXITCODE
    Remove-Item Env:\OHS_AUTO_UPDATE
    Pop-Location
    if ($rc -ne 0 -or -not ($chk -match '^IMPORT_OK$')) {   # 토큰은 실행 결과로만 나오게(파이썬 오류 출력에 명령 원문이 보여도 오판 없게)
        Say "중단: 새 코드 검사 실패 → 배포 안 함`n$($chk | Select-Object -Last 6 | Out-String)"
        Set-Content -Path "$Mon\bad.txt" -Value $ver -Encoding ASCII
        $Res = "check-fail $ver"
        exit 3
    }

    # 4) 백업(최근 5개만 보관)
    $bk = Join-Path $Mon ("backup\" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $bk -Force | Out-Null
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($src.Length + 1)
        $old = Join-Path $Mon $rel
        if (Test-Path $old) {
            $d = Join-Path $bk $rel
            New-Item -ItemType Directory -Path (Split-Path $d) -Force | Out-Null
            Copy-Item $old $d -Force
        }
    }
    if (Test-Path "$Mon\deployed.txt") { Copy-Item "$Mon\deployed.txt" "$bk\deployed.txt" -Force }
    Get-ChildItem (Join-Path $Mon 'backup') -Directory | Sort-Object Name -Descending | Select-Object -Skip 5 |
        Remove-Item -Recurse -Force

    # 5) 배포
    $prev = Health
    Get-ChildItem $stage -Recurse -Directory -Filter '__pycache__' | Remove-Item -Recurse -Force
    Get-ChildItem $stage -Recurse -File | ForEach-Object {
        $d = Join-Path $Mon $_.FullName.Substring($stage.Length + 1)
        New-Item -ItemType Directory -Path (Split-Path $d) -Force | Out-Null
        Copy-Item $_.FullName $d -Force
    }
    Remove-Item $stage -Recurse -Force
    Set-Content -Path "$Mon\deployed.txt" -Value $ver -Encoding ASCII
    if ($NoRestart) { $Res = "copied $ver"; Say "파일 교체 완료($ver) - 재시작은 직접"; exit 0 }
    if ($prev -and -not ($prev.PSObject.Properties.Name -contains 'v')) {
        $Res = "copied $ver"
        Say "파일 교체 완료($ver) - 지금 서버는 자동 재시작 기능이 없는 예전 버전 → 관리자 권한으로 한 번 재시작 필요"
        exit 0
    }
    if ($prev) { New-Item -ItemType File -Path "$Mon\restart.flag" -Force | Out-Null }   # 서버가 꺼져 있으면 bat 반복문이 새 파일로 알아서 띄움

    # 6) 확인 → 실패 시 되돌리기
    if (WaitVersion $ver 60) { $Res = "deployed $ver"; Say "배포 성공: $ver ($commit)"; exit 0 }
    Say "배포 실패: 60초 안에 새 버전 응답 없음 → 되돌림($bk)"
    Set-Content -Path "$Mon\bad.txt" -Value $ver -Encoding ASCII
    Get-ChildItem $bk -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($bk.Length + 1)
        Copy-Item $_.FullName (Join-Path $Mon $rel) -Force
    }
    $back = if (Test-Path "$bk\deployed.txt") { (Get-Content "$bk\deployed.txt" -Raw).Trim() } else { 'manual' }
    if (Health) { New-Item -ItemType File -Path "$Mon\restart.flag" -Force | Out-Null }   # 새 코드가 떠 있으면 내려서 예전 파일로
    if (WaitVersion $back 60) { Say "되돌림 완료: $back 로 동작 중" } else { Say '되돌림 후에도 응답 없음 - 확인 필요' }
    $Res = "rolled-back $ver"
    exit 4
}
catch {
    $Res = 'error'
    Say "오류: $($_.Exception.Message)"
}
finally {
    try { Set-Content -Path $Last -Value ("$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') " + $(if ($Auto) { 'auto' } else { 'manual' }) + " $Res") -Encoding UTF8 } catch { }
    Remove-Item $Lock -Force -ErrorAction SilentlyContinue
}
