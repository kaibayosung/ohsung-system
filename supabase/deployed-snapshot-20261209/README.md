# Supabase 서버 함수 스냅샷 (2026-12-09)

운영 중인 Supabase 서버 함수(Edge Function) 57개의 **배포본 소스 사본**입니다.
레드팀 검토 결론 "배포된 코드가 저장소에 없으면 복구 불가"에 따라 보관합니다.

## 들어 있는 것
- `<함수이름>/` — 배포본 소스 (index.ts 등)
- `_manifest_1~3.tsv` — 함수별 `이름 / verify_jwt / 버전 / 파일수 / 비밀값포함여부 / 용도`
- `_cron_jobs.tsv` — 예약 작업(pg_cron) 목록, 시각은 UTC (KST = UTC+9)

## 지운 것 (공개 저장소 대비)
- DB 비밀번호, 접속 주소, 포트, API 키, JWT, 알림 토픽 → 모두 빈 값 또는 `REDACTED`
- 공장 주소는 `FACTORY-HOST.invalid`, 포트는 `0` 으로 바꿔 둠
- 따라서 **이 사본을 그대로 배포하면 동작하지 않습니다.** 정상입니다.

## 복구 순서 (함수가 지워졌거나 프로젝트를 새로 만들 때)
1. 비밀번호 관리기에서 Supabase 비밀값(LEVELER_DB_*, VIMS_*, HANJUM_API_BASE, NTFY_TOPIC 등)을 꺼내
   Supabase 대시보드 → Edge Functions → Secrets 에 등록
2. 코드 안의 `REDACTED` 부분은 하드코딩 대신 `Deno.env.get(...)` 로 읽도록 되어 있는지 확인
3. `supabase functions deploy <이름>` (verify_jwt 값은 manifest 2번째 칸을 따름)
4. `_cron_jobs.tsv` 를 보고 예약 작업 재등록

## 주의
- 이 폴더를 push 하기 전에 **GitHub 저장소를 비공개로 전환**하세요. (구조·함수명 노출 최소화)
- 시험용·임시 함수(이름에 test/probe/debug/temp 포함)는 정리 대상이며 지우기 전 확인을 받습니다.
