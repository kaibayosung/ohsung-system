# GitHub 저장소를 비공개로 바꾼 뒤 한 번만 실행: 개발 PC가 코드를 "읽기만" 할 수 있는 토큰 등록
# 토큰 만들기: GitHub → Settings → Developer settings → Fine-grained tokens
#   Repository access: Only select repositories → ohsung-system
#   Permissions: Contents = Read-only (그 외 없음)
# 토큰은 Windows 자격 증명 관리자에 저장되고 화면·파일에 남지 않음
$sec = Read-Host '읽기 전용 GitHub 토큰 붙여넣기(화면에 안 보임)' -AsSecureString
$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try { $tok = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
if (-not $tok) { Write-Host '입력 없음 - 취소'; exit 1 }
"protocol=https`nhost=github.com`nusername=ohs-deploy`npassword=$tok`n" | git credential approve
$tok = $null
$env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never'
git -c safe.directory=* -C C:\ohs-repo fetch -q origin main 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) { Write-Host '확인 완료: 개발 PC가 비공개 저장소를 읽을 수 있습니다.' } else { Write-Host '실패: 토큰 권한(Contents Read-only, ohsung-system 선택)을 확인하세요.' }
