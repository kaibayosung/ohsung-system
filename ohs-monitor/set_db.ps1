# 공장 DB 접속 정보를 이 PC 사용자 환경 변수에 저장 (비밀번호는 화면에 보이지 않게 입력)
$u = Read-Host "DB 사용자 이름"
$s = Read-Host "DB 비밀번호" -AsSecureString
$p = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
[Environment]::SetEnvironmentVariable("OHS_DB_USER", $u, "User")
[Environment]::SetEnvironmentVariable("OHS_DB_PASS", $p, "User")
Write-Host "저장했어요. 모니터링 서버를 다시 시작합니다..."
Get-CimInstance Win32_Process -Filter "Name='python.exe'" | ? { $_.CommandLine -like '*monitor_app*' } | % { Stop-Process -Id $_.ProcessId -Force }
Write-Host "약 10초 뒤 공장 DB 직접 연결로 바뀝니다. 확인: http://127.0.0.1:8100/health  (db.mode 가 direct)"
