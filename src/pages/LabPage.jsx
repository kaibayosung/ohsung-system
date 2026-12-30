// src/pages/LabPage.jsx
// 오성철강 연구실 — AI 도입계획안에서 제안한 신규 기능(OCR 문서인식, 카카오톡 주문접수 채널,
// FAX 작업요청서 접수, 현장 코일확정 등)을 실제 개발 전에 UI로 먼저 보여주는 공간.
// 기존 '테스트' 메뉴를 대체합니다.
//
// 디자인: 카드형 대시보드. 프로젝트가 계속 늘어나도 PROJECTS 배열에 항목 하나만 추가하면
// 자동으로 카테고리에 맞는 카드가 생기는 구조라, 탭이 옆으로 계속 늘어나 복잡해지는 문제가 없습니다.
import React, { useState } from 'react';
import { COLORS } from './test/theme';
import { OcrDocumentIntake, KakaoOrderChannel, FaxJoborderIntake, FieldCoilConfirm, OrderFlowV2 } from './test/proposalScreens';
import { SeparatorSetupScreen } from './test/separatorSetup';
import { SalesTargetCustomerList } from './test/salesTargetScreen';
import { CustomerOrderTrackerScreen } from './test/customerOrderTrackerScreen';
import { CustomerChatbotScreen } from './test/customerChatbotScreen';
import { IncidentAnalysisSample } from './test/incidentAnalysisScreen';
import { CashFlowPnlDemo } from './test/cashFlowPnlScreen';
import { DepositReconcileDemo } from './test/depositReconcileScreen';
import { LevelerWorkStatus } from './test/levelerWorkStatusScreen';
import { CoilAnalysisScreen } from './test/coilAnalysisScreen';
import { CoilAiHelperScreen } from './test/coilAiHelperScreen';
import { CoilAiHelperWorkScreen } from './test/coilAiHelperWorkScreen';
import { WorkStatusBoardV2 } from './test/workStatusBoardV2Screen';
import { LevelingCoilDetailScreen } from './test/levelingCoilDetailScreen';
import { LevelingProcessDashboardScreen } from './test/levelingProcessDashboardScreen';
import { LevelingStrokeMonitorScreen } from './test/levelingStrokeMonitorScreen';
import { LevelingLineNmsScreen } from './test/levelingLineNmsScreen';
import { LevelingSummaryBoardScreen } from './test/levelingSummaryBoardScreen';
import { DashboardSyncMonitorScreen } from './test/dashboardSyncMonitorScreen';
import { DashboardReconcileScreen } from './test/dashboardReconcileScreen';
import { DailyBriefingScreen } from './test/dailyBriefingScreen';

// 새 프로젝트를 추가할 때는 여기에 한 줄만 더하면 됩니다 — category가 같으면 같은 섹션에 묶입니다.
// "생산현장 도구"처럼 항목이 많은 카테고리는 group으로 한 번 더 묶어서 보여줍니다(선택 사항).
// external을 채우면(별도 배포 URL이 있는 경우) 카드 클릭 시 새 탭으로 열리고, 없으면 이 페이지 안에서 바로 열립니다.
//
// [2026-09-29 재정리] "생산현장 도구"에 30개(전체의 68%)가 몰려 있어 6개 소분류(group)로 나누고,
// 분류 섹션 순서·소분류 순서·소분류 안의 서비스 순서를 모두 "최근에 만든 것이 위" 기준(git 최초
// 배포일)으로 재정렬했습니다. 목업 승인 내역은 대화 기록 참고.
const PROJECTS = [
  // ── 라인 화면 (2026-12-25 사용자: "연구실에 탭을 만들어서 링크를 추가해줘") — 세 라인 화면만 모은 바로가기. 같은 주소의 '다크팩토리' 카드는 그대로 둠 ──
  { key: 'line-factory-3d', label: '3D 공장 — 세 라인 · 사무실 · 서버', icon: '🏭', category: '라인 화면', desc: '공장을 3D로 보면서 라인이나 사무실을 눌러 가까이 갑니다. 작업지시는 사무실에서 라인으로, 작업 완료와 불량 의심은 라인에서 사무실로 오가는 모습을 실제 기록으로 보여 줍니다. 실시간과 하루 다시 보기가 있습니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/factory-3d', badge: '실데이터 연동', isNew: true, updated: '2026-12-28' },
  { key: 'line-slitter1', label: '슬리터 1 라인', icon: '🟩', category: '라인 화면', desc: '지금 작업, 기다리는 코일, 코일 정보와 작업 난이도, 작업 흐름을 봅니다. 「공정만 보기 / 작업 내용 보기」와 날짜 고르기가 있습니다. PLC가 없어 시작·완료 시각은 그린ERP 기록으로 추정합니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/slitter1-line', badge: '실데이터 연동', isNew: true, updated: '2026-12-25' },
  { key: 'line-slitter2', label: '슬리터 2 라인', icon: '🧵', category: '라인 화면', desc: '지금 작업, 기다리는 코일, 코일 정보와 작업 난이도, 작업 속도 흐름을 PLC 실데이터로 봅니다. 「공정만 보기 / 작업 내용 보기」와 날짜 고르기가 있습니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/slitter2-line', badge: '실데이터 연동', isNew: true, updated: '2026-12-25' },
  { key: 'line-leveling', label: '레벨링 라인', icon: '📐', category: '라인 화면', desc: '지금 작업, 기다리는 코일, 코일 정보, 작업 속도 흐름, 평탄도를 PLC 실데이터로 봅니다. 「공정만 보기 / 작업 내용 보기」와 날짜 고르기가 있습니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/leveling-line', badge: '실데이터 연동', isNew: true, updated: '2026-12-25' },
  // ── AI 헬퍼 상용 (2026-12-23 사용자: "최종 버전을 새로 만들고 상용으로 탭을 별도로") — 현장 태블릿은 이 화면만 사용 ──
  { key: 'leveler-final', label: '레벨러 AI 헬퍼 — 상용 최종 (현장 태블릿)', icon: '🧑‍🏭', category: 'AI 헬퍼 (상용)', desc: '현장 태블릿에서 여는 실제 작업 화면. 박스를 한 번 누르면 한줌 PAD 없이 작업과 AI 카메라 검사가 바로 시작되고, 검사가 실제로 켜졌는지 확인해서 보여 줍니다. 라인이 도는데 검사가 꺼져 있으면 빨간 경고. 메뉴 5개: 작업 선택 · 지금 작업(장수·지금 할 일·장비 상태) · 설정값 확인(작업지시·같은 규격 평균과 비교) · 불량 확인(사진 보고 실제 불량/문제 없음 기록) · 지난 작업. 한/영. 바로가기 /leveler', external: '/leveler', badge: '상용', isNew: true, updated: '2026-12-23' },
  { key: 'ai-helper-devpc', label: '레벨러 AI 헬퍼 — 장비 그림 한 페이지 (개발 PC, 영어)', icon: '🛠️', category: 'AI 헬퍼 (상용)', desc: '작업 목록에서 작업을 고르고, 한 페이지에서 박스 선택·지금 몇 장째·문제를 모두 봅니다. 장비 그림에서 문제가 난 곳이 빨강·노랑으로 바뀌고 할 일을 옆에 적어 줍니다(코일 안 고름, 텐션 카메라·PC 멈춤, 텐션·절단 길이 틀림, 평탄도·표면 의심). 완료·중지·계속 버튼, 중지한 코일은 다음 날에도 같은 번호로 이어집니다. 실제 라인에 신호를 보내는 화면. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/ai-helper', badge: '상용', isNew: true, updated: '2026-12-24' },
  // ── 다크팩토리 (2026-12-21 사용자: "연구실에 탭을 하나 만들어서 다크팩토리 아래에") — 개발 PC가 공장 DB를 직접 읽는 실시간 라인·현장 태블릿 화면 ──
  { key: 'leveling-line-devpc', label: '레벨링 라인 현황 — 오늘 실적·속도·평탄도 (개발 PC)', icon: '📐', category: '다크팩토리', desc: '슬리터 2 라인 현황과 같은 방식의 레벨링 화면. 왼쪽→오른쪽 3D 라인(언코일러·레벨러 롤·표면 카메라·피더·평탄도 레이저·시어·적재대), 장비별 PLC 실데이터, 오늘 실적(코일·판 수)·가동률·평소 대비 분당 판 수, 완료·대기 코일, 진행률. 평탄도를 누르면 판 입체(레이저 단면) 화면이 뜹니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/leveling-line', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  { key: 'leveling-line-small-devpc', label: '레벨링 라인 현황 — 작은 글씨 (개발 PC)', icon: '🔎', category: '다크팩토리', desc: '레벨링 라인 현황과 같은 화면·같은 실데이터를 글씨 2/3 크기로. 왼쪽 코일 칸·위 KPI·아래 속도 그래프를 줄여 3D 라인이 더 넓게 보입니다. 사무실 모니터·발표용. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/leveling-line-small', badge: '실데이터 연동', isNew: true, updated: '2026-12-22' },
  { key: 'slitter2-line-devpc', label: '슬리터 2 라인 현황 — 오늘 실적·속도·불량 (개발 PC)', icon: '🧵', category: '다크팩토리', desc: '연구실 「슬리터 2 라인 현황」과 같은 화면을 개발 PC가 직접 제공. 공장 DB는 개발 PC가 2초에 한 번만 읽어 모든 화면에 나눠 주므로 화면을 여러 대 켜도 Supabase 트래픽이 늘지 않음. 오른쪽→왼쪽 3D 라인, 장비별 PLC 실데이터, 오늘 실적·가동률·평소 대비 속도·AI 불량 의심(사람 확인 전). 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/slitter2-line', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  { key: 'factory-lines-devpc', label: '공장 공정 한눈에 — 세 라인 상태·정체 (개발 PC)', icon: '🏭', category: '다크팩토리', desc: '슬리터 1·슬리터 2·레벨링을 3D 공장 한 장에. 라인마다 지금 상태(슬리터 2·레벨링은 PLC, 슬리터 1은 그린ERP 작업 지시), 지금 코일·진행, 오늘 끝낸 코일, 기다리는 코일. 기다리는 무게가 가장 큰 라인을 「정체」로 표시합니다. 라인이나 카드를 누르면 그 라인 현황 화면으로 들어갑니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/factory-lines', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  { key: 'slitter1-line-devpc', label: '슬리터 1 라인 현황 — 작업 예정·완료 코일·오늘 실적 (개발 PC)', icon: '🟩', category: '다크팩토리', desc: '현장 영상을 본떠 만든 슬리터 1 3D 라인(언코일러·교정 롤·1번 루프·분리 원판·슬리터 칼날·2번 루프·텐션·리코일러). 슬리터 1은 PLC가 없어 그린ERP 작업 지시 상태로 움직입니다: 지금 작업 중인 코일·줄 수, 진행률(지난 시간 ÷ 오늘 평균 작업 시간, 추정), 언코일러 옆에 작업 예정 코일, 리코일러 옆에 작업 완료 코일(줄 수만큼 좁은 코일 묶음), 오늘 코일별 작업 시간 막대, 날짜 고르기·다시 보기. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/slitter1-line', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  { key: 'leveling-flat-tablet-live-devpc', label: '레벨링 평탄도 태블릿 — 발주사·규격·코일·박스·장수 + 실시간 판 입체 + 앞뒤 불량 (개발 PC)', icon: '📱', category: '다크팩토리', desc: '현장에 세워 두는 가로 태블릿. 맨 위에 발주사·규격·코일 ID·박스(번호·이 박스 장수·계획)·장수를 크게, 그 아래 판이 레이저를 지나가는 동안 입체로 솟아오르고 잘리면 최종 판정(괜찮음·주의·많이 휨). ◀ 앞 불량 / 다음 불량 ▶ 으로 이 코일의 불량·주의 판을 넘겨 보고, 2분 안 누르면 지금 판으로 돌아옵니다. 아래 줄 = 이 코일 불량·주의 판. 장비 판정은 사람 확인 전. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/leveling-flat-tablet', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  { key: 'leveling-tablet-devpc', label: '레벨링 현장 태블릿 — 지금 코일·박스·상태 (개발 PC)', icon: '📟', category: '다크팩토리', desc: '레벨링 라인 옆에 띄워 두는 큰 글씨 화면. 가동/정지, 지금 코일(발주처·규격·코일 ID·무게), 판 수와 계획, 박스별 장수·남은 장수, 분당 판 수, 오늘 실적, 평탄도 확인 필요 수. 화면 꺼짐 방지. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/leveling-tablet', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  // ── 장관 시연 (2026-12-20) — 대형 화면·태블릿용, 실데이터 읽기 전용. 매출 금액은 표시 안 함 ──────────────
  { key: 'minister-quality-report-s2', label: '품질 결과서 — 슬리터 (통계 · 사진 · 영상)', icon: '📑', category: '장관 시연', desc: '코일 하나의 품질 결과서. 첫 화면에서 그 코일을 실제 장비 기록대로 입체로 다시 돌리고, AI가 표시한 자리마다 멈춰 사진을 띄웁니다. 아래에서 AI가 찾은 자리를 코일 지도에서 눌러 사진·AI 표시·그 순간 영상으로 봅니다. 다른 날짜·코일 선택, 한국어/English, 인쇄·PDF. AI 표시는 사람 확인 전 기록. 개발 PC에서 열립니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/quality-report?line=s2', badge: '실데이터 연동', isNew: true, updated: '2026-12-29' },
  { key: 'minister-quality-report-lv', label: '품질 결과서 — 레벨러 (표면 · 평탄도 3D · 영상)', icon: '📑', category: '장관 시연', desc: '코일 하나의 품질 결과서. 첫 화면에서 판이 레이저를 지나 쌓이는 모습을 입체로 다시 보여 주고, 많이 휜 판에서 사진을 띄웁니다. 평탄도는 레이저로 잰 판을 한 장씩 입체로 돌려 보고, 평평한 판과 휜 판이 지나가는 영상을 나란히 비교합니다. 표면은 AI가 표시한 곳에서 벨트 테이프·손을 걸러 낸 결과와 사진·영상입니다. 한국어/English, 인쇄·PDF. 개발 PC에서 열립니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/quality-report?line=lv', badge: '실데이터 연동', isNew: true, updated: '2026-12-29' },
  { key: 'minister-quality-report-en', label: 'Quality Report (English) — Slitter · Leveler', icon: '🌐', category: '장관 시연', desc: '품질 결과서 영어 화면. Slitter: every AI finding on the coil map with photo and clip. Leveler: every measured sheet in 3D, flat and bent sheets side by side, surface photos. 위쪽 단추로 슬리터·레벨러를 바꿉니다. 개발 PC에서 열립니다. 개발 PC 접속 코드 필요.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/quality-report?line=s2&lang=en', badge: '실데이터 연동', isNew: true, updated: '2026-12-29' },
  { key: 'minister-customer-portal', label: '고객사 포털 — (주)대한강재 화면', icon: '🏢', category: '장관 시연', desc: '고객사가 직접 보는 포털을 (주)대한강재로 고정해 바로 엽니다. 재고 현황(재고통계·두께별 분포)·작업 내역·미출고 리스트·출고·입고 내역·발주하기를 그린ERP 실데이터로 보여 주고, 다른 거래처 목록은 보이지 않습니다. 바로가기 /?portal=(주)대한강재 · 직원 로그인 필요.', external: '/?portal=' + encodeURIComponent('(주)대한강재'), badge: '실데이터 연동', isNew: true, updated: '2026-12-28' },
  { key: 'minister-slitter2-tech', label: '슬리터 2 적용 기술 (움직이는 화면)', icon: '🎬', category: '장관 시연', thumb: '/slitter2-tech/card.jpg', desc: '풀기에서 감기까지 철판이 흐르는 그림 위에 슬리터 2에 들어간 기술 5가지를 차례로 보여 줍니다. 1번 속도·멈춤 분석(CCTV와 장비 기록을 같은 시각으로 비교), 3번 AI 헬퍼(너무 빠르면 바로 알림)는 크게 따로 나옵니다. 고객사 이름은 가렸고 로그인 없이 열립니다.', external: '/slitter2-tech.html', badge: '움직이는 화면', isNew: true, updated: '2026-12-28' },
  { key: 'minister-leveling-tech', label: '레벨링 적용 기술 (움직이는 화면)', icon: '🎬', category: '장관 시연', thumb: '/leveling-tech/card.jpg', desc: '풀기에서 쌓기까지 코일이 판이 되는 그림 위에 레벨링에 들어간 기술 6가지를 차례로 보여 줍니다. 1번 텐션 화면 읽기(휴대폰 카메라로 옛 장치를 읽음), 2번 AI 헬퍼(설정이 틀리면 바로 알림), 5·6번 휜 판 찾기는 크게 따로 나옵니다. 고객사 이름은 가렸고 로그인 없이 열립니다.', external: '/leveling-tech.html', badge: '움직이는 화면', isNew: true, updated: '2026-12-28' },
  { key: 'minister-equipment-tech', label: '슬리터 2 · 레벨링 적용 기술 한눈에 보기', icon: '🔧', category: '장관 시연', thumb: '/equipment-tech/card.jpg', desc: '슬리터 2와 레벨링 장비에 들어간 기술 11가지를 장비 그림과 실제 화면 사진으로 한 장에 보여 줍니다. 「빠르게 넘겨 보기」로 약 40초에 다 넘어갑니다. 고객사 이름은 가렸고 로그인 없이 열립니다.', external: '/equipment-tech.html', badge: '실제 화면', isNew: true, updated: '2026-12-28' },
  { key: 'minister-dark-factory', label: '다크팩토리 엔드이미지', icon: '🌙', category: '장관 시연', thumb: '/dark-factory/card.jpg', desc: '우리 공장이 가려는 마지막 모습. 코일 하나가 입고 → 주문 → 코일 고르기 → 내부 물류 → 가공 → 고객 알림 → 배송을 지나는 길을 3D로 보여 주고, 「지금 / 최종 모습」을 바꿔 봅니다.', external: '/dark-factory.html', badge: '제안', isNew: true, updated: '2026-12-25' },
  { key: 'minister-safety-3d', label: '사람이 다치지 않는 공장 (3D) — 지게차 · 호이스트', icon: '🦺', category: '장관 시연', thumb: '/safety-3d/card.jpg', desc: '2027 모델공장 과제 1. 카메라와 AI가 라벨을 읽는 「내리지 않는 지게차」와, 덜 걸린 후크와 사람을 알아채고 멈추는 「안전 호이스트」를 「지금 / 목표」로 이어 보여 줍니다. 모델마다 약 24초. 좌우 화살표로 단계 이동, 스페이스로 멈춤. 아직 없는 기능을 그린 그림입니다.', external: '/safety-3d.html', badge: '제안', isNew: true, updated: '2026-12-29' },
  { key: 'minister-slitter1-ax', label: '50년 된 기계, 교체 없이 AI 설비로 변신 (3D) — 슬리터 1', icon: '🔄', category: '장관 시연', thumb: '/slitter1-ax/card.jpg', desc: '2027 모델공장 과제 2. 통째로 바꾸기 어려운 50년 된 슬리터 1에서 기계는 그대로 두고 전기·통신 장치와 조작 판넬만 디지털로 바꿔, 작업자의 솜씨를 데이터로 모으고 AI를 쓰는 장비로 변신하는 모습을 「지금 / 목표」로 보여 줍니다. 약 30초. 좌우 화살표로 단계 이동, 스페이스로 멈춤. 아직 없는 기능을 그린 그림입니다.', external: '/slitter1-ax.html', badge: '제안', isNew: true, updated: '2026-12-30' },
  { key: 'minister-services-map', label: '오성철강 스마트 지도 (3D)', icon: '🗺️', category: '장관 시연', desc: '주문부터 출하, 경영, 시스템까지 여덟 곳을 3D 공장 한 장에 보여 줍니다. 서비스 58가지를 현장에서 씀/실제 기록/시연/제안으로 나눠 칸칸이 표시하고, 아직 안 된 일도 한 줄씩 적었습니다. 시스템 상태와 슬리터·레벨러 품질 결과서를 바로 열고, 이름으로 서비스를 찾을 수 있습니다. 직원 로그인 필요.', external: '/ohsung-services.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-29' },
  { key: 'minister-factory-floor', label: '현장 상태 디오라마 — 슬리터2 · 레벨링 3D', icon: '🏭', category: '장관 시연', desc: '실사형 3D 공장에서 슬리터2·레벨링이 실제 PLC 값으로 움직입니다(라인 정지면 장비도 멈춤, 「시연 동작」 버튼은 예시 표시). 장비를 누르면 오늘(작업 없으면 최근 작업일) 생산 코일·무게, 속도와 같은 규격 평균 비교, AI 외관 검사(세이지 빔스)·판 1장마다 평탄도 결과가 나옵니다.', external: '/factory-floor.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-factory-quality', label: '품질 관제 — AI 외관 검사 + 판 1장마다 평탄도', icon: '🔍', category: '장관 시연', desc: '큰 화면 한 장에 슬리터2 AI 외관 검사 실제 사진·코일 길이 지도(의심 위치)와 레벨링 판 지도·측정 사진을 6초마다 자동으로 넘겨 보여 줍니다. AI 기록은 사람 확인 전 의심 기록으로 표시. 날짜 선택 가능.', external: '/factory-quality.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'slitter2-line-flow', label: '슬리터 2 라인 현황 — 오늘 실적·속도·불량', icon: '🧵', category: '장관 시연', desc: '슬리터 2만 따로 보는 화면. 철판이 오른쪽에서 왼쪽으로 흐르는 3D 라인 위에 장비별 PLC 실데이터, 오늘 실적(코일·무게·금액), 지금 상태·가동률, 같은 두께 평소 속도 대비 빠름/느림, AI 불량 의심(사람 확인 전)과 사진. 직원 로그인 필요.', external: '/slitter2-line.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-21' },
  { key: 'minister-slitter2-live', label: '슬리터 2 — 장비별 실시간 디오라마', icon: '🛠️', category: '장관 시연', desc: '언코일러·교정 롤·1·2번 루프·AI 외관 카메라·슬리터 나이프·텐션 스탠드·리코일러마다 PLC 실데이터(약 2초 간격)를 3D 장비 위에 보여 줍니다. 오늘 작업이 없으면 마지막 작업일 다시 보기, 날짜·시각 선택, 코일별 진행률. 직원 로그인 필요.', external: '/slitter2-live.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-leveling-live', label: '레벨링 — 장비별 실시간 디오라마', icon: '🛠️', category: '장관 시연', desc: '언코일러 텐션 판독·레벨러 부하율·이송 위치·표면 AI·평탄도 레이저·절단 판 수·적재 박스를 장비마다 실데이터로 3D 위에 보여 줍니다. 판 수는 PLC 이송 위치 리셋 방식(ERP 판 수와 대조). 다시 보기·날짜 선택. 직원 로그인 필요.', external: '/leveling-live.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-factory-vision', label: '오성철강의 끝 그림 — 무엇이 필요한가 (3D, 제안)', icon: '🌅', category: '장관 시연', desc: '우리가 가려는 공장의 모습과, 주문·창고·슬리터1·슬리터2·레벨링·품질·출고·경영·데이터 9개 구역마다 필요한 것 41가지(장비·센서, 데이터, 시스템, 사람·운영, 결정)를 지금 → 다음 단계 → 끝 그림으로 전환해 3D로 보여 줍니다. 회사 확정 전 제안안, 기간·비용 제외.', external: '/factory-vision.html', badge: '제안', isNew: true, updated: '2026-12-20' },
  { key: 'minister-factory-stock', label: '공장 전체 재고 · 작업 현황 디오라마 (3D)', icon: '🏗️', category: '장관 시연', desc: '원자재 창고 코일(고객사 색), 슬리터1·슬리터2·레벨링의 그날 작업과 대기, 가공 끝·출고 대기 코일, 입고·출고 트럭을 3D로 보여 줍니다. 날짜를 고르면 그린ERP 자료로 그날 상태를 되돌려 계산(추정). 10일 돌려 보기. 직원 로그인 필요.', external: '/factory-stock-diorama.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-stock-unshipped', label: '고객사 코일 재고 · 미불출', icon: '📦', category: '장관 시연', desc: '그린ERP 재고·미불출·출고 자료로 고객사별 보관 코일(가공 전 / 가공 끝·안 나감), 재고 일수(최근 90일 출고 기준, 적정 7~30일은 가정), 미불출 코일 목록과 기다린 날수를 큰 화면에 보여 줍니다. 직원 로그인 필요.', external: '/stock-unshipped.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-inout-flow', label: '코일 입고 · 출고 흐름', icon: '🔁', category: '장관 시연', desc: '그린ERP 입고·출고 전표로 날마다 입고(위)·출고(아래) 무게 그래프, 고객사별 입고·출고·늘고 줄음, 들어와서 나가기까지 걸린 날(중간값), 코일별 내역을 7/30/90일로 보여 줍니다. 직원 로그인 필요.', external: '/inout-flow.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-slitter2-diorama', label: '슬리터 2 현장 디오라마 (3D, 단독)', icon: '🎞️', category: '장관 시연', desc: '슬리터 2 라인만 크게 보는 3D 디오라마. 실제 PLC 값으로 장비가 움직이고, 장비를 누르면 그 장비가 하는 일과 실적·속도(같은 규격 평균 비교)·AI 외관 검사 의심 기록이 나옵니다.', external: '/slitter2-diorama.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-leveling-diorama', label: '레벨링 현장 디오라마 (3D, 단독)', icon: '🎞️', category: '장관 시연', desc: '레벨링 라인만 크게 보는 3D 디오라마. 실적·운전(설정 속도)·판 1장마다 평탄도 판정(확인 필요 판)을 장비 위에서 보여 줍니다.', external: '/leveling-diorama.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-slitter2-quality', label: '슬리터 2 품질 관제 (큰 화면, 단독)', icon: '👁️', category: '장관 시연', desc: '세이지 빔스 AI 외관 검사 사진·코일 길이 지도(의심 위치)·코일별 의심 기록을 슬리터 2만 큰 화면으로. 6초마다 사진 자동 넘김.', external: '/slitter2-quality-room.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-leveling-quality', label: '레벨링 품질 관제 (큰 화면, 단독)', icon: '🧱', category: '장관 시연', desc: '판 지도(전체 판 번호 기준)·측정 사진·코일별 확인 필요 판 수를 레벨링만 큰 화면으로.', external: '/leveling-quality-room.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-flatness', label: '평탄도, 수집 그 너머 — 개발사 측정 위에 오성철강 × Claude', icon: '📐', category: '장관 시연', desc: '레벨러 평탄도를 목적별 화면 5개로 나눴습니다. ①한눈에 보기(장관용): 검증 루프(12/14 장비 오류 발견 → 12/16 개발사 수정 → 12/17 전후 검증), 같은 판 1장을 장비 기록과 우리 화면으로 비교, 6단계 사다리, 데이터에서 찾은 사실 ②현장 작업자 화면(가로 태블릿·큰 글씨·지금 할 일, 작업 없으면 지난 작업 다시 보기) ③사무실 진행 현황(코일별 양호율·코일 지도·확인할 판과 영상 위치) ④품질 발견 5가지(판정 불가 추이·판 수 불일치·첫 박스 경보·위치 몰림) ⑤코일별 검사 기록(시범·내부 참고용 인쇄). 장비 판정(flatness_plate)·그린ERP·PLC·비전 경보를 읽기만 하며, 연결이 안 되면 12/20 저장본으로 보여 줍니다. 레드팀 2회 검토. 바로가기 /flatness-showcase.html', external: '/flatness-showcase.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-flatness-field', label: '레벨링 평탄도 — 작업자 태블릿 (판 1장마다 확인)', icon: '📟', category: '장관 시연', desc: '레벨러 평탄도 장비 기록(DB flatness_plate)을 5초마다 읽어 가로 태블릿에 큰 글씨로 보여 줍니다. 지금 판의 판정(양호/확인 필요/판정 불가), 같은 위치에서 반복되면 「지금 할 일」 알림, 코일 판 지도, 최근 판 줄. 작업이 없으면 지난 작업을 다시 보여 줍니다. AI 판정은 불량 확정이 아니라 「확인 필요」입니다.', external: '/flatness-field.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'minister-flatness-scan', label: '레벨링 판 입체 등고선 — 레이저가 왼쪽→오른쪽으로 지나며 측정', icon: '🗻', category: '장관 시연', desc: '날짜·코일·판을 고르면 그 판이 레이저 아래를 왼쪽(레벨러)에서 오른쪽(적재)으로 지나가며 등고선 입체로 그려집니다. 색 = 높이(평평 → 2.5px 이상), 가장 큰 곳 말풍선(앞 끝에서 몇 mm · 어느 쪽 가장자리), 굽은 곳 목록, 정확도(실측 단면 수·실측 칸 비율·길이 ±80mm·폭 ±30mm·높이 잡음). 빗금 = 단면 사이 예측 칸. 데이터는 개발 PC 절단 판 입체 계산을 읽기만 해서 저장한 사본(tools/export_flat_scan.py로 내보낸 뒤 push) — 개발 PC에는 아무것도 올리지 않음.', external: '/flat-scan.html', badge: '실측 저장본', isNew: true, updated: '2026-12-20' },
  { key: 'minister-flatness-diorama', label: '레벨링 평탄도 — 사무실 3D 디오라마', icon: '🧊', category: '장관 시연', desc: '언코일러 → 레벨러 → 평탄도 레이저 → 절단 → 적재까지 3D로 그리고, DB에 판 기록이 들어올 때마다 판이 잘려 적재 더미에 쌓입니다(색 = 판정). 확인 필요 판은 3D에서 빨갛게 표시되고, 목록을 누르면 그 판을 3D 더미에서 찾아 줍니다. 바닥에는 코일 판 지도. 작업이 없으면 지난 코일을 배속 다시 보기.', external: '/flatness-diorama.html', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  // ── 0. 레벨러 평탄도 (개발 PC) — 연구실 맨 위 탭 (2026-12-10) ──────────────
  { key: 'leveling-flat-now-devpc', label: '⭐ 현장 태블릿 — 지금 판 입체 (아주 단순 · 지난 작업 찾기, 개발 PC)', icon: '📱', category: '레벨러 평탄도 (개발 PC)', desc: '현장 작업자용 가로 태블릿. 지금 코일의 발주처·코일 번호·규격·장수, 센서가 다 켜져 있는지(정상이면 한 칸, 문제 있을 때만 표시), 지금 판 입체(돌리기·확대)와 판정(괜찮음/주의/많이 휨/측정 부족)을 크게 봅니다. 「지난 작업 찾기」로 날짜·코일을 고르면 그 코일의 불량·주의 판을 다시 봅니다. 판이 다 지나간 뒤 확인 버튼으로 현장 판정 기록.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-now', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'leveling-flat-quality-devpc', label: '⭐ 품질 분석 — 판 입체 + 당시 CCTV 영상 + 판정 사진 (사무실, 개발 PC)', icon: '🔬', category: '레벨러 평탄도 (개발 PC)', desc: '품질 관리용 사무실 화면. 날짜·코일을 고르면 판 목록(불량·주의/확인 안 함/측정 부족/전체), 가운데 판 입체, 오른쪽에 그 판이 지나갈 때의 녹화 영상(재생 누를 때만 불러옴)과 한줌 판정 사진을 같이 봅니다. 판마다 불량/정상/이물질/조명 반사로 사람 확인을 남기고, 고객용 검사 기록으로 바로 넘어갑니다.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-quality', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'leveling-flat-ops-devpc', label: '⭐ 운영 일지 — 하루 라인 가동·검사 장비·레이저 측정 (현장 운영자, 개발 PC)', icon: '🗓️', category: '레벨러 평탄도 (개발 PC)', desc: '현장 운영자용 하루 일지. 분 단위 시간 줄에 PLC 켜짐·라인 움직임, 한줌 검사 작업 구간(라인은 도는데 검사 안 하는 시간은 주황), 레이저 단면 측정 수, 코일 작업을 겹쳐 보여 줍니다. 10분 넘는 정지·검사 빠짐·측정 끊김을 문제 목록으로 뽑고, 작업별 판 수·불량·측정 부족을 표로 정리합니다.', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-ops', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'leveling-flat-sales-devpc', label: '⭐ 영업 요약 + 고객용 검사 기록 PDF (영업이사, 개발 PC)', icon: '💼', category: '레벨러 평탄도 (개발 PC)', desc: '영업이사용 화면. 1일·7일·30일 동안 고객사별 코일·판 수, 사람이 확인한 불량, 확인 중(1.5px 넘고 아직 확인 안 한 판), 측정 부족을 카드와 표로 봅니다. 코일마다 「검사 기록」을 누르면 고객용 A4 검사 기록(/mon/flat-report)이 열리고 인쇄·PDF로 저장해 고객사에 직접 보냅니다(사람이 확인한 불량만 불량으로 표시).', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-sales', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'leveling-flat-scan-devpc', label: '⭐ 레벨러 판 입체 등고선 — 레이저가 판을 지나가며 측정 (날짜·코일 선택, 개발 PC)', icon: '🗻', category: '레벨러 평탄도 (개발 PC)', desc: '날짜와 코일을 고르면 PLC 절단 판 1장마다 레이저 실측 높이를 입체 등고선으로 그립니다. 판이 왼쪽(레벨러)에서 들어와 레이저를 지나 오른쪽(적재)으로 나가며, 지나간 부분부터 높이 색(평평→2.5px 이상)이 나타납니다. 다 지나가면 굽은 곳 상자(번호)와 가장 큰 곳(앞 끝에서 몇 mm · 어느 쪽 가장자리)을 표시. 오른쪽에 정확도(실측 단면 수·실측 칸 비율·길이 위치 오차·높이 잡음), 아래에 코일의 판 줄(색 = 가장 큰 높이). 오늘 작업 중이면 새 판이 잘릴 때마다 자동으로 따라감. 연속 재생. 데이터 = 절단 판 입체(levcut)와 같은 계산. 바로가기 desktop-tdp9hrt…/mon/flat-scan', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-scan', badge: '실데이터 연동', isNew: true, updated: '2026-12-20' },
  { key: 'leveling-flat-defect-devpc', label: '⭐ 레벨링 불량 실시간 — 현장 태블릿 (개발 PC)', icon: '🚨', category: '레벨러 평탄도 (개발 PC)', desc: '현장 태블릿에 켜 두는 화면. 방금 잘린 판 1장을 입체로 크게 보여 주고 양호·주의·불량을 크게 표시합니다(기준: 가장 높은 실측 칸 1.0px 이상 주의, 1.5px 이상 불량 — 개발 PC 환경변수 OHS_DEFECT_PX로 변경). 가장 큰 곳은 말풍선으로 「앞 끝에서 몇 mm · 어느 쪽 끝에서 몇 mm」, 웨이브 구역은 번호. 아래에 가로·길이 단면, 구역 목록, 영상·판정 그림 보기, 현장 확인 버튼(불량 맞음/괜찮음/모르겠음 — 개발 PC verify.sqlite에 저장). 불량 판이 잘리면 위에 빨간 띠 30초. 맨 아래 최근 판 줄(색 = 판정). 탭 없음, 화면 꺼짐 방지. 계산은 「절단 판 입체」와 같음. 지난 코일은 주소 뒤에 ?coil=코일번호&date=날짜. 바로가기 desktop-tdp9hrt…/mon/flat-defect', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-defect', badge: '실데이터 연동', isNew: true, updated: '2026-12-11' },
  { key: 'leveling-flat-cut-devpc', label: '⭐ 레벨러 절단 판 입체 — 잘린 판 1장마다 (지금 작업 · 지난 작업, 개발 PC)', icon: '🧱', category: '레벨러 평탄도 (개발 PC)', desc: '실제로 잘린 판 1장마다 레이저 실측 표면을 입체로 봅니다. 「지금 작업」은 새 판이 잘릴 때마다 자동으로 따라가고(지나가는 중인 판 진행 mm 표시), 「지난 작업」은 날짜·코일로. 왼쪽에 박스별 판 번호 타일(색 = 가장 높은 곳 단계, 줄무늬 = 측정 부족), 가운데 판 1장 크게(가장 높은 곳 이름표·「앞 끝에서 몇 mm」 치수선, 파란 눈금 = 실측 단면 위치, 빗금 = 측정 없음) 또는 박스 안 24장 모아 보기, 판 모양(잡음 걸러 매끄럽게) / 원본 단면 전환. 오른쪽에 판 정보, 그 판이 레이저 아래를 지난 순간의 녹화 영상(3초 전부터)과 평탄도 판정 그림, 측정 정확도(실측 단면 수·덮은 비율·위치 오차·시간 맞춤), 박스별 PLC 절단 장수와 작업지시 대조. 절단 장수는 역송·수동 리셋·머리 자르기를 빼고 셈(12/10 QJ3CXB 278장 = 지시 68·68·68·73 + 처음 1장). 카메라~칼날 거리는 현장 실측 전이라 미보정 표시. Supabase 미사용(영상 재생만 기존 플레이어). 바로가기 desktop-tdp9hrt…/mon/flat-cut', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-cut', badge: '실데이터 연동', isNew: true, updated: '2026-12-11' },
  { key: 'leveling-flat-pc-devpc', label: '⭐ 레벨러 평탄도 분석 — 사무실 PC (지난 작업까지, 개발 PC)', icon: '🧭', category: '레벨러 평탄도 (개발 PC)', desc: '사무실 PC용 평탄도 분석 화면. 날짜·코일을 골라 지난 작업까지 봄. 왼쪽 판 목록(불량·확인 전·주의·가림·전체, 판정 그림 썸네일·확인 상태), 가운데 판 입체(mm 눈금, 「앞 끝에서 몇 mm · 어느 쪽 끝에서 몇 mm」 치수선과 이름표, 높이 과장 3단계) / 위에서 본 판 전환, 아래 가로·길이 단면. 오른쪽 AI 판정 그림 · 녹화 영상(판정 5초 전부터), AI 판정 항목 6개 기준 대비 막대, 이 판 기록(장비 판정·개발 PC 실측·현장/사무실 확인), 확인 버튼(진짜 불량 / AI 틀림 / 모르겠음)+메모. 맨 아래 코일 전체 길이 지도(박스·판별 높이·불량·흠집, 누르면 그 판). 레이저 입체는 12/10 수집 시작 이후 작업만 — 그 전은 판정 그림·항목·영상으로 확인. Supabase 미사용(영상 재생만 기존 플레이어). 바로가기 desktop-tdp9hrt…/mon/flat-pc', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-pc', badge: '실데이터 연동', isNew: true, updated: '2026-12-10' },
  { key: 'leveling-flat-field-devpc', label: '⭐ 레벨러 평탄도 — 현장 화면 (켜 두기만, 개발 PC)', icon: '🖥️', category: '레벨러 평탄도 (개발 PC)', desc: '현장 대형 태블릿에 켜 두기만 하는 화면 — 탭 없음, 손대지 않아도 됨. 평소엔 레이저 카메라 실시간 그림과 큰 판정 글씨(정상/불량/판 없음), 최근 판 판정 줄. AI가 불량을 감지하면(라인 가동 중일 때만) 저절로 빨간 「불량 확인」 화면으로 바뀌고 경보음 — 그 순간 AI 판정 그림, 앞뒤 몇 초를 반복 재생, 찾는 곳(박스 몇, 위에서 몇 번째 판, AI가 본 문제). 약 10초 뒤 장비 최종 판정으로 「불량 확정」 또는 「취소」, 30초 뒤 저절로 실시간으로 돌아옴. 확인 버튼(진짜 불량 / 평평함 = AI 틀림 / 넘기기)은 화면 터치 또는 키보드형 실물 버튼(1·2·3)으로, 결과는 개발 PC에 저장(한줌 DB에 쓰지 않음). 화면 꺼짐 방지 포함 — 키오스크 앱으로 띄우면 됨. Supabase 미사용. 바로가기 desktop-tdp9hrt…/mon/flat-field', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-field', badge: '실데이터 연동', isNew: true, updated: '2026-12-10' },
  { key: 'leveling-flat-tablet-devpc', label: '⭐ 레벨러 평탄도 — 현장 태블릿 (실시간 · 판 모양 · 지도, 개발 PC)', icon: '📱', category: '레벨러 평탄도 (개발 PC)', desc: '현장 작업자용 가로 태블릿 화면(853×533부터, 큰 화면은 비율대로 커짐). 위쪽 탭 3개: ①실시간 — 레이저 카메라 화면 + 지금 판 단면 + 한줌 실시간 판정(정상/불량)과 항목별 기준 대비 막대, ②판 모양 — 아래 설명, ③지도 — 코일 전체 길이 위에 박스 띠, 위=표면 흠집 · 아래=평탄도 불량·가림, 판별 실측 높이 띠, 지금 위치, 오른쪽에 박스별 판정 카드(누르면 그 판 모양). 판 모양: 맨 위 큰 띠에 판정(정상/주의/불량/기록 없음)과 「작업자 쪽 가장자리 물결」처럼 어디가 어떻게 휘었는지 한 줄, 가운데에 철판을 위에서 본 그림(휜 곳 색칠 + 양쪽 가장자리 옆모습 + 판 앞에서 몇 m), 오른쪽에 제일 많이 휜 곳 숫자·가로 단면·할 일. 최신 판을 자동으로 따라가고(라인 가동 중 3초마다), 판 번호를 누르면 그 판을 보다가 1분 뒤 최신 판으로 돌아옴. 새 불량이 뜨면 띠가 깜빡임. 판정은 한줌 장비 판정 우선, 모양은 개발 PC 레이저 실측 단면. 높이는 mm 보정 전까지 px 단계로 표시. Supabase 미사용. 처음 한 번 접속 코드 입력. 바로가기 desktop-tdp9hrt…/mon/flat-tablet', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-tablet', badge: '실데이터 연동', isNew: true, updated: '2026-12-10' },
  { key: 'leveling-flat-3tab-devpc', label: '⭐ 레벨러 평탄도 — 실시간 · 판 모양 · 코일 지도 (개발 PC)', icon: '🧊', category: '레벨러 평탄도 (개발 PC)', desc: '레벨러 평탄도를 탭 3개로 봅니다. ①실시간: 카메라 2 레이저 화면 + 지금 판의 폭 방향 단면(레이저 실측, 왼쪽·가운데·오른쪽 높이) + 최근 판 판정 줄. ②판 모양: 철판을 위에서 내려다본 그림에 휜 곳을 색으로 칠하고, 위아래 줄에 양쪽 가장자리를 옆에서 본 모양(물결)을, 제일 높은 곳에 「여기 · 판 앞에서 몇 m」 표를 붙임. 제일 많이 휜 곳·가로 단면·모양(가장자리 물결/가운데 볼록)·할 일 한 줄. 최신 판을 3초마다 자동으로 따라감. ③코일 지도: 코일 전체 길이(m) 위에 박스 구간, 위=표면 흠집, 아래=평탄도 불량·가림, 판별 최대 높이 띠와 지금 위치. 개발 PC가 공장 DB와 카메라 화면을 직접 읽어 Supabase 미사용(트래픽 없음). 단면 실측은 라인이 움직일 때만 초당 3회 저장, 14일 보관 — 개발 PC 반영 이후 작업부터 입체가 쌓입니다. 높이는 화면 픽셀 기준(mm 보정 전). 처음 한 번 접속 코드 입력. 바로가기 desktop-tdp9hrt…/mon/flat-3tab', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-3tab', badge: '실데이터 연동', isNew: true, updated: '2026-12-10' },
  { key: 'leveling-flat-3d-live-devpc', label: '⭐ 레벨러 실시간 판 입체 경보 — 개발 PC 직접 서비스 (Supabase 미사용)', icon: '🚨', category: '레벨러 평탄도 (개발 PC)', desc: '실시간 판 입체 경보와 같은 화면을 개발 PC(모니터링 서버)가 직접 제공하는 판. 공장 DB를 개발 PC가 바로 읽어 Supabase 호출 없음(응답 약 0.1~0.3초), 한줌 실시간 판정 신호를 서버가 0.4초마다 밀어줘서 기준 초과 1~2초 안에 경보. 라인 정지 중 판정(가짜 판)은 PLC 이송 기준으로 걸러 표시하고 경보도 울리지 않음. 인터넷 어디서나 열림(태블릿 설치 불필요), 처음 한 번 접속 코드 입력(기기별 180일 유지). 개발 PC가 꺼지면 이 주소는 안 열리니 그때는 /flat-3d-live 사용. 바로가기 desktop-tdp9hrt…/mon/flat-3d-live', external: 'https://desktop-tdp9hrt.tail8d1b48.ts.net/mon/flat-3d-live', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'daily-briefing', label: '데일리 브리핑 (메일·일정)', icon: '📬', category: '업무 지원', desc: 'Gmail·네이버 메일(Gmail 자동 전달분)·구글 캘린더를 10분마다(KST 07~21시) 확인해 오늘 꼭 할 일 Top 3, 오늘·내일 일정(이동시간 부족 경고), 급한 순 중요 메일(회신/마감/공고/거래처)을 한 화면에 정리합니다. Claude로 분류·요약, 「처리」로 목록 정리. 읽기 전용 — 메일 발송·삭제 없음. 소유자(관리자) 계정만 열람. mail-briefing-sync Edge Function + mail_items/briefing_runs 실데이터.', badge: '실데이터 연동', isNew: true, updated: '2026-11-26' },
  { key: 'slitter2-floor-demo-kr', label: '슬리터2 현장 화면 — 작업중 시연', icon: '🎬', category: '제품 시연', desc: '가동 작업이 없어도 슬리터2 현장 화면의 「현재 작업」 뷰를 항상 보여주는 시연. 과거 가동 코일을 작업 중처럼 재생해 진행률·라인 흐름·텐션 1~4·라인 속도가 실시간처럼 움직입니다. 대표·고객 시연용(자체 완결형). 바로가기 /slitter2-floor-demo-kr.html', external: '/slitter2-floor-demo-kr.html', badge: '시연', isNew: true, updated: '2026-11-12' },
  { key: 'leveling-floor-demo-kr', label: '레벨링 현장 화면 — 작업중 시연', icon: '🎬', category: '제품 시연', desc: '가동 작업이 없어도 레벨링 현장 화면의 「현재 작업」 뷰를 보여주는 시연. 과거 가동 코일(실데이터)을 시간순으로 재생해 박스 진행·이송/부하/텐션/사이클·OCR 텐션이 실시간처럼 움직입니다. 대표·고객 시연용. 바로가기 /leveling-floor-demo-kr.html', external: '/leveling-floor-demo-kr.html', badge: '시연', isNew: true, updated: '2026-11-12' },
  { key: 'slitter2-quality-live-demo', label: '슬리터2 품질검사 (SAIGE VIMS) — 시연', icon: '🔎', category: '제품 시연', desc: '세이지 VIMS 외관검사 실데이터 시연 — 날짜별 작업 코일 리스트에서 코일을 고르면 결함 목록(유형·발생위치·이상점수·리뷰상태)과 상세, 불량 이미지 확대·4채널 영상 UI를 봅니다. 날짜를 고르면 동작하므로 시연에 바로 사용(가동 작업 없어도 과거 날짜로 보여줌). 바로가기 /slitter2-quality-live', external: '/slitter2-quality-live', badge: '실데이터', isNew: true, updated: '2026-11-12' },
  { key: 'slitter2-quality-tablet-demo', label: '슬리터2 품질검사 — 현장 태블릿 시연 (가로)', icon: '📱', category: '제품 시연', desc: '세이지 VIMS 외관검사를 현장 작업자용 가로 태블릿으로 — 날짜를 고르면 그날 작업 코일이 ①신호등 카드(양호/주의/불량 + 작업/총결함/미확인/양품률 요약)로 뜨고, 코일을 고르면 ②종합 판정 배너 + 코일 길이 지도(거리 m축에 위=슬리팅 이전 / 아래=슬리팅 이후 결함, 유형별 색) + 결함 유형별 집계, 결함·유형을 누르면 검출 이미지·히트맵(AI)·구간 영상·위치(m)·이상점수·카메라·리뷰상태를 봅니다. 날짜를 고르면 동작해 대표·고객 시연에 바로 사용. 큰 글씨·큰 터치, 작은 화면(853×533) 최적화. vims Edge Function 실데이터. 바로가기 /slitter2-quality-tablet', external: '/slitter2-quality-tablet', badge: '실데이터', isNew: true, updated: '2026-11-17' },
  { key: 'leveling-coil-quality-demo', label: '레벨링 품질측정 — 시연', icon: '🩻', category: '제품 시연', desc: '레벨러 코일 품질 실데이터 시연 — 날짜·코일을 고르면 코일 길이 지도(위=표면 흠집 / 아래=평탄도·평탄도 v2 위치), 결함 검출 이미지·웨이브 단면, 박스별 녹화 영상, 박스별 품질 보고서를 봅니다. 가동 작업이 없어도 과거 날짜로 보여줘 시연에 바로 사용. 바로가기 /leveling-coil-quality.html', external: '/leveling-coil-quality.html', badge: '실데이터', isNew: true, updated: '2026-11-12' },
  { key: 'leveling-coil-quality-tablet-demo', label: '레벨러 코일 품질 — 현장 태블릿 시연 (가로)', icon: '📱', category: '제품 시연', desc: '현장 작업자용 가로 태블릿 품질 화면 시연 — 날짜를 고르면 그날 작업 코일이 ①오늘 작업 신호등 카드(양호/주의/불량 + 작업/불량/양호율 요약)로 뜨고, 코일을 고르면 ②종합 판정 배너 + 코일 길이 지도(위=표면 흠집 / 아래=평탄도, 📷현장사진) + 박스별 타일, 결함·박스를 누르면 검출 이미지·웨이브 단면·구간 영상·당시 운영 상태를 봅니다. 가동 작업이 없어도 과거 날짜로 보여줘 대표·고객 시연에 바로 사용. 큰 글씨·큰 터치, 작은 화면(853×533) 최적화. 바로가기 /quality-tablet', external: '/quality-tablet', badge: '실데이터', isNew: true, updated: '2026-11-16' },
  { key: 'leveler-ai-helper-pro', label: '레벨러 AI 헬퍼 (통합) — 시연', icon: '🎬', category: '제품 시연', desc: '레벨링 현장 작업자용 통합 AI 헬퍼 프로토타입 — 왼쪽 메뉴(작업 선택·현재 상태·장비 셋팅값·추세·분석·지난 작업)로 네비게이션. 현재 상태는 장비 그림 위에 운행 수치(텐션·부하·이송속도)+평소 대비, 박스 전환, 장비 셋팅값 확인, 결함 팝업(웨이브 도식/스크래치 알림)·지난 작업 대비 가이드 포함. 16:9 태블릿·한/영 토글. 레벨링 PLC(LEVELING_DATA) 실데이터 연동 — 미연결 시 예시값 유지. 샘플(예시) 데이터로 보여주는 시연본 — 왼쪽 메뉴 하단 🎬시연 버튼으로 불량 팝업(웨이브/스크래치)을 띄워볼 수 있음. 바로가기 /leveler-ai-helper-demo.html', external: '/leveler-ai-helper-demo.html', badge: '시연', isNew: true, updated: '2026-11-16' },
  { key: 'service-monitor', label: '시스템 상태 모니터', icon: '🖥️', category: '생산현장 도구', group: '시스템 상태 모니터', desc: '개발서버·비전서버(38080)·SAIGE VIMS(8095)·MariaDB·AI서버·텐션 판독(OCR)·Supabase·Vercel이 지금 살아있는지 초록/빨강으로 한눈에 봅니다. Supabase 함수가 서버 쪽에서 각 서비스를 점검하며 15초마다 자동 갱신. 모바일 우선. 바로가기 /service-monitor.html', external: '/service-monitor.html', badge: '실데이터 연동', isNew: true, updated: '2026-11-12' },
  // ── 1. 생산현장 도구 (32개, 최신 10/6) ──────────────────────────────
  // 소분류: 입출고 · 재고 관제 (1개, 10/6)
  { key: 'ohsung-flow-hud', label: '입출고 · 재고 인사이트 관제 (홀로그램)', icon: '🛰️', category: '생산현장 도구', group: '입출고 · 재고 관제', desc: '입고→재고→가공→출고 흐름을 홀로그램 관제 화면 한 장으로 보여줍니다. 30일 일별 입출고·누적 순증감, 달력 히트맵, 월별 추이, 요일 패턴, 거래처 집중도(파레토), 재고 보관기간·두께 분포, 미출고 소진 예측, AI 인사이트와 챗봇 시연까지 포함합니다. 입출고·재고·미수는 2026-10-06 그린ERP 실데이터 스냅샷, 라인 가동·품질은 샘플입니다.', external: '/ohsung-flow-hud.html', badge: '실데이터 스냅샷', isNew: true, updated: '2026-10-06' },
  // 소분류: 슬리팅2 AI 헬퍼·모니터 (11개, 최신 10/8)
  { key: 'slitter2-floor-en', label: 'Slitter 2 Floor Screen (English)', icon: '🖥️', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: 'Landscape tablet screen for the Slitter 2 operator: job list, live tension 1–4 and line speed with forecast vs. past same-spec jobs, and full detail of past jobs. Design preview with part of the data real.', external: '/slitter2-floor-en.html', badge: '샘플', isNew: true, updated: '2026-10-08' },
  { key: 'slitter2-floor-kr', label: '슬리터2 현장 화면 (한국어)', icon: '🖥️', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '가로형 태블릿용 슬리터2 현장 화면 — 전체 작업 목록, 현재 작업의 텐션 1~4·라인 속도 시각화와 같은 규격 지난 작업 대비 예측, 지난 작업 완전 상세 기록. 시안 단계(일부 값만 실데이터).', external: '/slitter2-floor-kr.html', badge: '샘플', isNew: true, updated: '2026-10-08' },
  { key: 'slitter2-stop-analysis-en', label: 'Slitting2 Stop Analysis (English)', icon: '⏸️', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: 'Pick a date to see that day’s Slitting2 job durations and mid-work stops as stats and charts, then click a job to open its full PLC time series. Real-data.', external: '/slitter2-stop-analysis-en.html', badge: '실데이터 연동', isNew: true, updated: '2026-09-29' },
  { key: 'slitter2-stop-analysis-kr', label: '슬리터2 정지 분석 (한국어)', icon: '⏸️', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '날짜를 고르면 그날 슬리터2 전체 작업의 소요시간과 중간정지(설비가 RUN 상태에서 실제로 완전히 멈춘 구간) 건수·시간을 통계와 그래프로 보여줍니다. 작업을 클릭하면 해당 코일의 PLC 전 구간 시계열(속도·전류·텐션·지름·길이)이 열립니다. 실데이터로 동작합니다.', external: '/slitter2-stop-analysis-kr.html', badge: '실데이터 연동', isNew: true, updated: '2026-09-29' },
  { key: 'slitter2-today-worktime', label: '슬리터2 작업시간 — 오늘 요약', icon: '⏱️', category: '작업시간 분석', desc: '오늘(KST) 슬리터2 작업을 한 화면 요약 — 작업 수·총 작업시간·교체/대기·작업 중 정지 핵심지표, 하루 조업 구성(가동 vs 교체·대기) 바, 작업별 소요시간 막대(빨강=정지 발생), 작업 목록(시작·코일·거래처·규격·중량·작업시간·정지). ◀▶로 다른 날짜도 조회. plc_data·erp_data 실데이터(leveler-explore). 바로가기 /slitter2-today-worktime.html', external: '/slitter2-today-worktime.html', badge: '실데이터 연동', isNew: true, updated: '2026-11-13' },
  { key: 'slitter-before-after-kr', label: '슬리터 개선 전후 성과 비교 (한국어)', icon: '📊', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '개선 전(A)·개선 후(B) 기간을 골라 같은 기준으로 비교합니다. 슬리터2는 PLC 가동/정지로 같은 규칙 교체·규칙 변경 교체·가동률·첫 가동 시각을, 슬리터1은 작업 완료 간격으로 코일 주기를 계산하고, 일별 교체 시간 그래프와 교체 목록, 개선/악화/표본 부족 판정을 보여줍니다. 실데이터로 동작합니다.', external: '/slitter-before-after-kr.html', badge: '실데이터 연동', isNew: true, updated: '2026-10-13' },
  { key: 'slitter2-monitor-kr', label: '슬리터2 운행 정보 모니터 (한국어)', icon: '🧵', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '슬리터2 전 코일의 운행 정보를 모바일로 조회합니다. 날짜·코일을 고르고 길이 슬라이더를 움직이면 속도·텐션 등 모든 값이 해당 위치 기준으로 갱신됩니다. 실데이터로 동작합니다.', external: '/slitter2-monitor-kr.html', badge: '실데이터 연동', updated: '2026-09-02' },
  { key: 'slitter2-monitor-en', label: 'Slitting2 Run Monitor (English)', icon: '🧵', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: 'Mobile monitor for foreign workers to browse every Slitting2 coil run — pick a date and coil, then drag the length slider to see speed, tension and every other reading update at that exact position.', external: '/slitter2-monitor-en.html', badge: '실데이터 연동', updated: '2026-09-02' },
  { key: 'ai-helper-mobile-en', label: 'AI Helper Mobile (English)', icon: '📱', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: 'English version of the mobile AI Helper for the field — same real-time recommendations and live speed/tension comparison.', external: '/ai-helper-mobile-en.html', badge: '실데이터 연동', updated: '2026-08-21' },
  { key: 'ai-helper-mobile-kr', label: 'AI 헬퍼 모바일 (한국어)', icon: '📱', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '현장에서 폰으로 바로 보는 AI 헬퍼. 코일 상태(준비/가동중/완료)에 따라 예상 프리뷰 또는 실시간 속도·4존 텐션 비교를 자동으로 보여줍니다. 실데이터로 동작합니다.', external: '/ai-helper-mobile-kr.html', badge: '실데이터 연동', updated: '2026-08-21' },
  { key: 'coil-ai-helper-work', label: 'AI 헬퍼 (슬리팅 2/작업용)', icon: '🎯', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '코일을 선택하면 현재 진행 길이의 실측 속도·텐션1~4를 동일 사양 완료 코일 권장치와 비교해 적정/느림/빠름을 보여줍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-09' },
  { key: 'coil-ai-helper', label: 'AI 헬퍼 (슬리팅 2/지난작업보기)', icon: '🤖', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '가동 전 작업지시서를 선택하면 동일 사양 완료 코일들의 실측 데이터로 권장 속도·텐션·예상 가동시간을 추천합니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-09' },
  { key: 'coil-analysis', label: '코일 작업 상세 분석', icon: '🧭', category: '생산현장 도구', group: '슬리팅2 AI 헬퍼 · 모니터', desc: '날짜·코일을 선택하면 길이 구간별 속도·텐션 변화와 동일 사양 대비 편차를 보여줍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-09' },
  // 소분류: 테이퍼 텐션 원격 인식 (5개, 최신 9/2)
  { key: 'ai-tension-monitor', label: 'PR-DTC-3100 실시간 인식 (상용)', icon: '📡', category: '생산현장 도구', group: '테이퍼 텐션 원격 인식', desc: '폰 IP카메라 스트림을 개발서버의 ocr_monitor_production.py가 1분마다 Groq(Qwen3.8-27B)로 인식해 ai_tension_readings 테이블에 저장합니다. 출력%·전압·두께·시작경·장력설정·장력율 6개 값과 누적 현황, 최근 6시간 수신 커버리지, 최근 저장 레코드를 8초마다 갱신해 보여줍니다.', external: '/ai-tension-monitor.html', badge: '실데이터 연동', updated: '2026-10-15' },
  { key: 'ai-recognition-validation', label: 'AI 인식 검증 (개발용)', icon: '🧪', category: '생산현장 도구', group: '테이퍼 텐션 원격 인식', desc: '카메라 배포 전, 이미 확보한 PR-DTC-3100 사진 폴더를 선택하면 브라우저에서 직접 Groq(Qwen3.8-27B)를 호출해 값을 인식하고 사진과 나란히 비교합니다. 결과는 ai_recognition_validation_log 테이블에도 누적 저장됩니다.', external: '/ai-recognition-validation.html', badge: '개발용', updated: '2026-09-01' },
  { key: 'taper-tension-ingestion-status', label: '테이퍼 텐션 데이터 수신 확인', icon: '📶', category: '생산현장 도구', group: '테이퍼 텐션 원격 인식', desc: 'taper_tension_readings 테이블에 OCR 값이 실시간으로 계속 쌓이고 있는지 8초마다 확인합니다. 누적/오늘 저장 건수, 최근 6시간 수신 커버리지, 저신뢰도 비율, 최근 레코드를 보여줍니다. 테이블·조회 권한은 준비됐고, 카메라·ocr_monitor.py 연결 전까지는 대기 상태로 표시됩니다.', external: '/taper-tension-ingestion-status.html', badge: '실데이터 연동', updated: '2026-08-26' },
  { key: 'taper-tension-guide', label: '레벨링 작업 가이드 (외국인 근로자용)', icon: '🧭', category: '생산현장 도구', group: '테이퍼 텐션 원격 인식', desc: '작업일자·작업지시서를 고르면 코일 길이 진행에 따라 텐션 설정값을 어떻게 낮춰야 하는지, PLC 속도·사이클타임은 어떤지 큰 숫자로 보여줍니다. 아직 실측 연동 전이라 예시 데이터입니다.', external: '/taper-tension-guide.html', badge: '샘플', updated: '2026-08-18' },
  { key: 'taper-tension-monitor', label: '테이퍼 텐션 컨트롤러 원격 모니터링', icon: '📟', category: '생산현장 도구', group: '테이퍼 텐션 원격 인식', desc: '통신 포트가 없는 PR-DTC-3100 LCD를 카메라+OCR로 읽어 값을 뽑아내고, 외국인 운영자 대신 관리자가 폰으로 원격 확인·조치합니다. 카메라 거치 전 단계라 샘플 데이터입니다.', external: '/taper-tension-monitor.html', badge: '샘플', updated: '2026-08-17' },
  // 소분류: 현장 조회 · 배정 도구 (4개, 최신 9/1)
  { key: 'coil-inventory-search', label: '원자재 코일 검색 (발주서 매칭)', icon: '🔍', category: '생산현장 도구', group: '현장 조회 · 배정 도구', desc: '발주서에 적힌 거래처명·두께로 오성철강에 입고된 재고 코일을 찾아 작업에 쓸 코일을 고릅니다. 모바일 카드 화면, 조회/참고용이며 실데이터(그린ERP 재고)로 동작합니다.', external: '/coil-inventory-search.html', badge: '실데이터 연동', updated: '2026-09-28' },
  { key: 'work-status-lookup', label: '작업 확인 (거래처별 검색)', icon: '📞', category: '생산현장 도구', group: '현장 조회 · 배정 도구', desc: '기사님 전화 응대용 — 거래처명을 입력하면 레벨링·슬리터1·슬리터2 전체에서 코일ID/가공규격/무게/작업일자/작업여부를 최근순으로 찾아줍니다. 실데이터로 동작합니다.', external: '/work-status-lookup.html', badge: '실데이터 연동', updated: '2026-09-01' },
  { key: 'slitter-board', label: 'Slitter 1/2 Coil Board — 현장 태블릿 (English)', icon: '🔀', category: '생산현장 도구', group: '현장 조회 · 배정 도구', desc: '가로 태블릿용 단순 화면. 날짜를 고르면 슬리터1·슬리터2 코일을 나란히 보여 줌(코일 ID·가공규격·무게·업체·상태, 단가 없음). 오늘은 전날까지 남은 준비 작업도 함께 표시. 준비 상태 코일을 누르면 반대 슬리터로 바로 변경(leveler-line-swap, erp_data 실반영 + 변경 이력). 공장 DB를 바로 읽어 대시보드에서 바뀐 배정도 즉시 보임, 1분마다 자동 새로고침. 바로가기 /slitter-board', external: '/slitter-board', badge: '실데이터 연동', isNew: true, updated: '2026-12-04' },
  { key: 'slitter-line-swap-en', label: 'Slitter 1/2 Assignment Swap (English)', icon: '🔀', category: '생산현장 도구', group: '현장 조회 · 배정 도구', desc: 'Swap a ready work order between Slitter 1 and Slitter 2. Search by coil ID, filter by line, and see recent changes — writes directly to the live line assignment.', external: '/slitter-line-swap-en.html', badge: '실데이터 연동', updated: '2026-09-01' },
  { key: 'slitter-line-swap-kr', label: '슬리터1/2 작업 배정 변경 (한국어)', icon: '🔀', category: '생산현장 도구', group: '현장 조회 · 배정 도구', desc: '준비(미가동) 상태인 작업지시서를 골라 슬리터1↔슬리터2 라인 배정을 바꿉니다. 코일ID 검색, 라인 탭, 변경 이력을 지원하며 현장 공유용 링크로 실데이터에 바로 반영됩니다.', external: '/slitter-line-swap-kr.html', badge: '실데이터 연동', updated: '2026-09-01' },
  // 소분류: 레벨러 AI 헬퍼 (테스트용 목업, 11/2)
  { key: 'leveler-ai-helper-v2-mock', label: '레벨러 AI 헬퍼 v2 — 하단 탭 목업 (테스트용)', icon: '🧩', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '태블릿용 v2 클릭형 목업. 하단 탭 4개(지금 작업·불량·지난 작업·설비·추세) + 기록하기 버튼. 작업 고르기 → 작업 시작 → 진행·지금 할 일(텐션 권장값) → 불량 알림 팝업(맞음/아님/멈춤, 30초 재알림) → 코일 완료·품질 평가. 지난 작업은 같은 규격 먼저, 그때 쓴 텐션을 지금 코일과 겹쳐 보기. 예시 데이터로 움직이며 우측 아래 시연 도구로 속도·불량 발생·멈춤을 바꿀 수 있음. KR/EN. 바로가기 /leveler-ai-helper-v2-mock.html', external: '/leveler-ai-helper-v2-mock.html', badge: '목업', isNew: true, updated: '2026-12-04' },
  { key: 'leveler-ai-helper-v4-mock', label: '레벨러 AI 헬퍼 v4 — 시연본 스타일 목업 (한/EN)', icon: '🧩', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '시연본(leveler-ai-helper-demo) 화면 언어 그대로 왼쪽 메뉴 4개. ①작업 선택: 코일을 고르면 시작 전 셋팅 확인(코일번호·절단 길이·텐션 두께·속도를 작업지시 vs 지금 기계로 비교, 다 맞아야 시작) + 비슷한 규격 지난 작업 ②지금 작업: 진행률·지금 할 일 카드(텐션 낮추기·박스 교체·멈춤 이유 고르기)·최근 12장 품질·설비 띠·박스 ③불량: 어느 화면에서든 팝업(맞음/아님/기계 멈춤, 30초 재알림) + 이 코일/오늘 목록 ④지난 작업: 실제 작업 목록 + 11/27 CQK1793AA 다시 보기(실제 기록). 오늘 작업·지금 작업은 시연 데이터, 한/EN 전환. 바로가기 /leveler-ai-helper-v4-mock.html', external: '/leveler-ai-helper-v4-mock.html', badge: '목업', isNew: true, updated: '2026-12-04' },
  { key: 'leveler-replay-mock', label: '레벨러 지난 작업 다시 보기 (한국어 목업)', icon: '⏪', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '지난 레벨링 작업을 시간 막대로 되감아, 그 순간의 셋팅(속도·절단 길이)·모터 부하·텐션·AI 평탄도 판정·카메라 알림·영상 위치를 한 화면에서 봅니다. 사건 버튼(멈춤·불량 연속·셋팅 변경)을 누르면 그 순간으로 이동하고 원인 후보를 보여 줌. 11/27 CQK1793AA 실제 기록(LEVELING_DATA·ai_tension_readings·flatness_plate·detection_alert·recording_segment)으로 재생, 영상은 자리만 표시. 바로가기 /leveler-replay-mock.html', external: '/leveler-replay-mock.html', badge: '목업', isNew: true, updated: '2026-12-04' },
  { key: 'leveler-replay-mock-en', label: 'Leveler Job Replay (English mockup)', icon: '⏪', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: 'Rewind a past leveling job on a timeline and see, at any moment, the settings (speed, cut length), motor load, tension, AI flatness checks, camera alerts and video position. Event buttons (stops, defect runs, setting changes) jump to that moment and show a possible cause. Replays real records from Nov 27 (coil CQK1793AA); video is a placeholder. Link /leveler-replay-mock-en.html', external: '/leveler-replay-mock-en.html', badge: '목업', isNew: true, updated: '2026-12-04' },
  { key: 'leveler-ai-helper-ux-kr', label: '레벨러 AI 헬퍼 — 운영자 UI 기획 목업 (한국어)', icon: '🧩', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '운영자 입장에서 다시 설계한 레벨러 AI 헬퍼 화면 흐름 목업 (태블릿 가로 1280×800). ①코일 투입(ERP 작업지시 선택 → 코일ID PLC 자동 기록, 총 길이·장수 자동 계산, 텐션 컨트롤러 두께·시작직경 자동 대조) ②운전 중(길이 m 기준 위치·구간, 텐션·속도·부하율 vs 구간 권장값, 지금 할 일 카드, 길이별 텐션 그래프) ②-B 전체 데이터(ERP·PLC 19항목·텐션 카메라·품질 감지·연결 상태) ②-C 불량 감지 팝업 ③원터치 기록(텐션 변경·품질 이상·정지 사유·박스 교체) ④코일 완료(PLC 실측 vs ERP 계산, 박스별 장수, 텐션 변경 이력). 예시 데이터, 상단 KR/EN 전환. 바로가기 /leveler-ai-helper-ux-kr.html', external: '/leveler-ai-helper-ux-kr.html', badge: '목업', isNew: true, updated: '2026-12-04' },
  { key: 'leveler-ai-helper-ux-en', label: 'Leveler AI Helper — Operator UI Mockup (English)', icon: '🧩', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: 'Operator-first redesign of the Leveler AI Helper as a clickable landscape-tablet mockup (1280×800): load coil (job order → coil ID auto-written to PLC, auto length/sheet calc, pre-run checks), running screen by length (m) with per-segment targets and a single “do this now” card, all-data view (ERP, 19 PLC fields, tension camera, quality, links), defect popup, one-tap logging, and coil finish check. Sample data, KR/EN toggle. Link /leveler-ai-helper-ux-en.html', external: '/leveler-ai-helper-ux-en.html', badge: '목업', isNew: true, updated: '2026-12-04' },
  { key: 'defect-hub', label: '레벨링 품질측정 시스템', icon: '🩻', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '레벨링·슬리팅 불량 이미지 저장(레벨링·슬리터1·2 등록 한/영 + 관리자 조회) → 레벨링 불량 확인 모니터링(코일 길이 지도·현장 사진·보고서) → 레벨러 AI 헬퍼(작업 중 불량 시 팝업). 등록·조회·모니터링·AI 헬퍼를 한 메뉴에서. 바로가기 /leveling-defect-hub.html', external: '/leveling-defect-hub.html', badge: '시스템', isNew: true, updated: '2026-11-10' },
  { key: 'leveler-quality-admin', label: '레벨러 품질 Admin (PC) — 테스트', icon: '🧪', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: 'PC용 레벨러 품질 관리 화면 목업 — 코일을 고르면 ① 품질 보기(박스별 장마다 평탄도 칸 · 표면 결함 위치) ② 불량 이미지(불량마다 원본 · 확대 · 비교 3장, 실제 불량/과검출 판정) ③ 전체 영상(CAM1·CAM2 코일 전체 · 박스 구간 받기, 불량 시점 이동) ④ 품질 리포트(박스별 / 코일 전체, 한국어·English, PDF · 고객 보내기). 샘플 데이터 — 결함 종류 · 위치 · 현장 조치 등 일부 필드는 아직 DB에 없음.', external: '/leveler-quality-admin.html', badge: '샘플', isNew: true, updated: '2026-11-02' },
  { key: 'leveler-live-cam', label: '레벨러 품질 측정 영상 (실시간)', icon: '🎥', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '레벨러 카메라 2대(흠집검사 카메라1 · 편평도검사 카메라2)의 지금 화면을 몇 초마다 받아 보여 주는 간단한 화면. 사내 대시보드(38080)의 실시간 화면을 Supabase(leveling-live-cam)를 거쳐 https로 보여 줍니다. 화질 선택·일시정지·크게 보기, 10분 지나면 자동 멈춤. 바로가기 /leveler-cam', external: '/leveler-cam', badge: '실데이터', isNew: true, updated: '2026-11-05' },
  { key: 'leveling-defect-map', label: '레벨링 결함 지도 (실시간)', icon: '🗺️', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '레벨링 AI 비전검사(표면·편탄도) 결과를 코일→박스→몇 번째 장으로 지도처럼 봅니다. detection_alert(연속 프레임을 한 건으로 묶음)·inference_score_log(편탄도 좌·중·우)·LEVELING_DATA(박스·장수)를 leveling-quality Edge Function으로 읽어, 표면은 검출 사진+검사영역, 편탄도는 엣지웨이브/센터버클 판정과 좌·중·우 단면·휨까지 보여 줍니다. 날짜·코일 선택, 큰 글씨. 바로가기 /leveler-quality', external: '/leveler-quality', badge: '실데이터', isNew: true, updated: '2026-11-05' },
  { key: 'leveling-coil-quality', label: '레벨러 코일 품질 (작업목록·지도·영상·보고서)', icon: '🩻', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '큰 폰트 현장용. ①작업 목록(가공 규격·시작/종료·순서·단가/비용·품질 결과) → 작업 선택 → ②코일 길이 지도(박스 구분, 위=표면 흠집 / 아래=평탄도·v2 위치 기반) → 결함을 누르면 검출 이미지·정보와 웨이브 단면(센터버클/센터솟음/엣지웨이브), 당시 운영 상태 → ③박스별 녹화 영상 재생(평탄 CAM2/흠집 CAM1) → ④박스별 결과 보고서(장수·길이·휨·결함·속도·부하·텐션 + 판정, 인쇄). leveling-status + leveling-quality 실데이터. 바로가기 /leveling-coil-quality.html', external: '/leveling-coil-quality.html', badge: '실데이터', isNew: true, updated: '2026-11-10' },
  { key: 'leveling-coil-quality-tablet', label: '레벨러 코일 품질 — 현장 태블릿 (가로)', icon: '📱', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '현장 작업자용 가로 태블릿 전용 화면. ①오늘 작업(신호등 카드 + 작업/불량/양호율 요약) → 코일 선택 → ②코일 상세(종합 판정 배너 + 코일 길이 지도[위=표면 흠집 / 아래=평탄도, 📷현장사진] + 박스별 타일) → 결함·박스를 누르면 우측 상세(검출 이미지·웨이브 단면·구간 영상·당시 운영 상태). 큰 글씨·큰 터치로 작은 화면(853×533) 최적화. 데스크톱 /leveling-coil-quality 를 현장 태블릿용으로 재구성. leveling-status + leveling-quality + defect-images 실데이터. 바로가기 /quality-tablet', external: '/quality-tablet', badge: '실데이터', isNew: true, updated: '2026-11-16' },
  { key: 'leveling-status', label: '레벨러 작업 현황 (현황→상세→품질)', icon: '🏭', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '작업일을 고르면 그날 레벨링 작업을 한눈에 — 완료/대기 목록(규격·단가·금액·상태)과 진행중 공정 진행률. 완료 작업을 누르면 박스별 작업 흐름(간트)·평소 대비 속도·그때 장비 상태(부하·사이클·텐션)·박스별 품질·자동 분석을 봅니다. 품질 상세에서 평탄 휨 단면·표면 스크래치 결함 이미지·구간 영상까지. leveling-status + leveling-quality 실데이터(LEVELING_DATA·inference_score_log·detection_alert·leveler_jobs·ai_tension_readings). 바로가기 /leveling-status.html', external: '/leveling-status.html', badge: '실데이터', isNew: true, updated: '2026-11-10' },
  { key: 'leveling-quality-dashboard', label: '레벨링 품질 대시보드 (평탄도·결함 인사이트)', icon: '📊', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '레벨러 AI 비전검사(한줌) 실데이터로 하루 품질을 한 화면에 — 결함 지도(코일 길이/박스별 위치), 평탄도 휨량(warp) 추이, 판 단면 형상(좌·중·우 엣지웨이브), 결함 목록, AI 검출 이미지 갤러리(클릭 확대), 박스별 녹화 영상 카탈로그(CAM1 흠집·CAM2 평탄도). detection_alert·inference_score_log·recording_segment를 leveling-quality 함수로 읽음. 현재 2026-10-29(코일 W642) 기준 예시이며 날짜 선택형 확장 가능. 바로가기 /leveling-quality-dashboard', external: '/leveling-quality-dashboard', badge: '실데이터', isNew: true, updated: '2026-11-06' },
  { key: 'slitter2-quality', label: '슬리터2 품질측정 (목업)', icon: '🔎', category: '생산현장 도구', group: '슬리터2 AI 품질검사 (SAIGE VIMS)', desc: '세이지 VIMS 외관검사 결과를 작업 리스트→코일 상세로 봅니다. 작업 리스트(업체·규격·작업시간·결함수·상태)에서 코일을 고르면 결함 목록(유형별 필터)·결함 상세(발생위치·신뢰도·검출카메라·모델)로 이어지고, 불량 이미지를 누르면 크게 보는 팝업, 영상은 4채널을 하나씩 선택해 재생·다운로드합니다. 현재는 샘플 데이터 목업이며 8095 대시보드 분석 후 vm_inspection_result2 실데이터로 연동 예정. 바로가기 /slitter2-quality', external: '/slitter2-quality', badge: '목업', isNew: true, updated: '2026-11-06' },
  { key: 'slitter2-quality-live', label: '슬리터2 품질측정 (실데이터)', icon: '🔎', category: '생산현장 도구', group: '슬리터2 AI 품질검사 (SAIGE VIMS)', desc: '세이지 VIMS 외관검사(vm_inspection_result2)를 실시간으로 읽어, 날짜별 작업 코일 리스트(결함수·검사시간·카메라)→코일을 고르면 결함 목록(유형·발생위치 distance·이상점수 max_score·리뷰상태)과 상세를 봅니다. 결함유형·카메라(슬리팅 이전/이후)·모델명은 실데이터, 불량 이미지 클릭 확대 팝업과 영상 4채널 개별 선택 UI 포함. 이미지·영상 실파일은 VIMS 서버 https 서빙 경로 확정 후 연결, 업체명·규격은 그린ERP 연동 예정. vims Edge Function 사용. 바로가기 /slitter2-quality-live', external: '/slitter2-quality-live', badge: '실데이터', isNew: true, updated: '2026-11-06' },
  { key: 'slitter2-quality-tablet', label: '슬리터2 품질검사 — 현장 태블릿 (가로)', icon: '📱', category: '생산현장 도구', group: '슬리터2 AI 품질검사 (SAIGE VIMS)', desc: '현장 작업자용 가로 태블릿 전용 화면. ①오늘 작업(신호등 카드 + 작업/총결함/미확인/양품률 요약) → 코일 선택 → ②종합 판정 배너 + 코일 길이 지도(거리 m축에 위=슬리팅 이전 / 아래=슬리팅 이후 결함, 유형별 색) + 결함 유형별 집계 → 결함·유형을 누르면 검출 이미지·히트맵(AI)·구간 영상·위치(m)·이상점수·카메라·리뷰상태. 이미지 클릭 시 확대. 큰 글씨·큰 터치로 작은 화면(853×533) 최적화. 데스크톱 /slitter2-quality-live 를 현장 태블릿용으로 재구성. vims Edge Function 실데이터. 바로가기 /slitter2-quality-tablet', external: '/slitter2-quality-tablet', badge: '실데이터', isNew: true, updated: '2026-11-17' },
  { key: 'leveler-defect-trigger', label: '불량 발생 (시연 조작)', icon: '🚨', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '시연 조작용 리모컨 페이지(휴대폰). \'표면 스크래치 불량\' / \'평탄도 불량\' 버튼을 누르면 레벨러 AI 헬퍼 시연 화면에 빨간 알람이 뜸(같은 브라우저 즉시, 다른 기기 1~2초). \'알람 끄기\'로 해제. 헬퍼 시연 페이지를 먼저 열어 두세요. 바로가기 /leveler-defect-trigger.html', external: '/leveler-defect-trigger.html', badge: '시연', isNew: true, updated: '2026-11-10' },
  { key: 'leveler-ai-helper-demo', label: '[시연 전용 · 눌러도 작업 시작 안 됨] 레벨러 AI 헬퍼 — 불량 빨간 알람', icon: '🔴', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '시연용 — 실데이터로 코일/박스/지시서/셋팅/작업중 화면을 보여주고, 하단 \'🔴 불량 발생(시연)\' 버튼을 누르면 표면/평탄도 불량 빨간 알람이 번갈아 뜹니다(불량 이미지·위치·점수/휨 · 확인/사진저장/멈춤). 실제 작업 재생(기본 2026-11-10 17:28) 위에서 동작, 주소 뒤 ?asof=… 로 다른 작업 시각 지정 가능. 바로가기 /leveler-ai-helper-demo.html', external: '/leveler-ai-helper-demo.html', badge: '시연', isNew: true, updated: '2026-11-10' },
  { key: 'leveler-ai-helper-live', label: '레벨러 AI 헬퍼 (한/영) — 실시간', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '작업자 태블릿용 실데이터 헬퍼(한 화면에서 한/영 전환). 코일·박스 선택 → 지시서 → 장비 셋팅(지금 값 vs AI 추천) → 작업 중 모니터링. 작업 중 표면/평탄도 불량이 검출되면 화면이 빨간 알람으로 바뀌고(불량 이미지·위치), 확인·사진 저장(불량 등록)·멈춤을 고를 수 있음. 주소 뒤 ?asof=2026-10-29%2014:40:00 으로 과거 재생. 바로가기 /leveler-ai-helper.html', external: '/leveler-ai-helper.html', badge: '실데이터', isNew: true, updated: '2026-11-10' },
  { key: 'leveler-ai-helper-kr', label: '레벨러 AI 헬퍼 (한국어) — 테스트', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: '마크용 가로형 태블릿 화면 목업 — 코일 선택 → 박스 → 작업지시서·비고 확인 → 장비 셋팅(지금 값 vs 추천 값) → 작업 중(장수·게이지·코일 길이 그래프·AI 가이드, 표면/평탄도 결함 시 화면 빨간색 알람과 확인·빼기·멈춤) → 박스 장수 확인. 단계는 상단에서 자유롭게 이동. 샘플 데이터로 동작하는 테스트용.', external: '/leveler-ai-helper-kr.html', badge: '샘플', isNew: true, updated: '2026-11-04' },
  { key: 'leveler-ai-helper-en', label: 'Leveler AI Helper (English) — test', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨러 AI 헬퍼 (테스트)', desc: 'Landscape tablet mockup for the leveler operator: pick coil → box → work order and notes → machine setup (now vs suggested) → running (sheet count, gauges, chart along the coil, AI guide; the screen turns red on a surface or flatness defect with OK / remove / stop) → box count check. Jump between steps freely. Runs on sample data for testing.', external: '/leveler-ai-helper-en.html', badge: '샘플', isNew: true, updated: '2026-11-04' },
  // 소분류: 레벨링 모니터링 (11개, 최신 10/8)
  { key: 'leveling-flat-3d-live', label: '⭐ 레벨러 평탄도 — 실시간 판 입체 경보 (현장 태블릿)', icon: '🚨', category: '생산현장 도구', group: '레벨링 모니터링', desc: '불량을 바로 보고 라인을 멈추기 위한 화면(영상 없음). 한줌 실시간 판정 신호(개발 PC 중계, 1초)로 판이 카메라를 지나가는 도중 6개 항목 중 하나라도 기준을 넘는 순간 1~2초 안에 화면 위 빨간 경보 띠·테두리 깜빡임·경보음(「경보음 켜기」 한 번 터치)과 함께 3D 판에 그 길이 위치(앞 끝에서 몇 %, 실시간 측정)를 표시하고, 한줌이 그린 실시간 판정 그림의 빨간 이상 구간을 읽어 대략 폭 위치(왼쪽/오른쪽 끝에서 몇 mm, ±20mm)도 2~3초 안에 표시. 약 10초 뒤 장비 최종 판정으로 「불량 확정」(폭 위치 측정값·판정 사진 추가) 또는 「취소(가림 의심/정상)」로 바뀜. 지금 판이 지나가는 진행률, 자동으로 보기(새 불량/지금 판/멈춤), 판 고르기 줄. 실시간 신호가 끊기면 최종 판정 기준(약 10초 늦음)으로 자동 전환. 진행중 작업 없으면 작업 없음. 바로가기 /flat-3d-live', external: '/flat-3d-live', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'leveling-flat-3d', label: '⭐ 레벨러 평탄도 — 판 입체 보기 (현장 태블릿)', icon: '🧊', category: '생산현장 도구', group: '레벨링 모니터링', desc: '진행 중 코일의 판 한 장을 가공규격 크기(폭·길이·두께) 3D로 그리고 평탄도 문제 위치를 색(초록→노랑→빨강, 기준 대비)과 핀으로 표시. 새 불량이 나오면 자동으로 그 판을 그리고 테두리가 깜빡임(자동으로 보기: 새 불량/새 판/멈춤). 오른쪽에 판정·어디에(폭 위치는 카메라 보정한 측정값, 문제 구간 길이 비율 측정, 길이 방향 위치·모양은 추정 표시)·6개 항목·판정 사진, 아래 판 고르기 줄. 손가락으로 돌려 보기, 비스듬히/위에서/폭 단면. 진행중 작업이 없으면 작업 없음(마지막 작업 보기 버튼), ?coil=코일번호로 지난 코일 보기. 바로가기 /flat-3d', external: '/flat-3d', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'leveling-flat-live2', label: '⭐ 레벨러 평탄도 — 단순 화면 (불량 중심, 현장 태블릿)', icon: '📐', category: '생산현장 도구', group: '레벨링 모니터링', desc: '불량을 바로 보는 데 집중한 단순 화면. 「지금」: 왼쪽 ⅔ 카메라 영상(판정 그림, 누르면 크게) — 불량이면 영상 테두리가 빨갛게 깜빡이고 「불량 · 단차」처럼 종류 배지, 오른쪽에 큰 판정(정상/불량)·쉬운 설명·판 모양 단면, 아래 이번 코일 최근 불량 사진(누르면 크게). 진행중 작업이 없으면 작업 없음. 「지난 작업」: 코일 골라 코일 지도·판 다시 보기. 한/EN. 기존 /flat-live는 그대로. 바로가기 /flat-live2', external: '/flat-live2', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'leveling-flat-live2-en', label: 'Leveler Flatness — Simple view (English)', icon: '📐', category: '생산현장 도구', group: '레벨링 모니터링', desc: 'Defect-first simple screen in English: big live camera (red border and defect badge on a defect), large OK/DEFECT verdict with a plain reason, sheet side view, and recent defect photos of this coil. Past jobs tab with coil map and sheet review. Link /flat-live2-en', external: '/flat-live2-en', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'leveling-flat-live', label: '레벨러 실시간 평탄도 (현장 가로 태블릿)', icon: '📐', category: '생산현장 도구', group: '레벨링 모니터링', desc: '탭 2개: 「지금」 카메라 영상 크게 + 지금 판정·판 모양만, 「지난 작업」 코일을 골라 코일 지도·요약·판 다시 보기(저장 사진). 작업 중 평탄도를 가로 태블릿 한 화면에서 — 맨 위 판정 띠(정상/불량/가림 의심/대기)와 쉬운 설명(예: 왼쪽 끝이 들떴어요), 한줌 실시간 화면과 같은 카메라 영상(판정 중=레이저선·판정 그림, 판 없음=카메라 원본, 누르면 전체화면), 지금 판 단면 그림과 6개 항목 막대, 아래 코일 길이 지도(박스 구분, 불량=위 빨간 점, 가림 의심=아래 회색)와 요약·불량 유형. 점을 누르면 그 판의 저장 사진으로 다시 보기. 오른쪽 위 한/EN 전환. 카메라는 개발 PC 중계(/levlive) 경유라 초당 1~2장 수준. 바로가기 /flat-live', external: '/flat-live', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'leveling-flat-live-en', label: 'Leveler Live Flatness (English, landscape tablet)', icon: '📐', category: '생산현장 도구', group: '레벨링 모니터링', desc: 'Same live flatness screen in English — verdict bar with a plain-language reason (e.g. The left edge is lifting), live camera with the inspection drawing (raw camera when no sheet; tap to enlarge), side view of the sheet with six check bars, and a coil map by box (defects above in red, blocked views below in grey) with totals. Tap a dot to review that sheet with its saved photo. Korean/English toggle at top right. Link /flat-live-en', external: '/flat-live-en', badge: '실데이터 연동', isNew: true, updated: '2026-12-09' },
  { key: 'leveler-helper', label: '레벨러 AI 헬퍼 — 이전 상용판 (12/8)', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨링 모니터링', desc: '【새 상용판은 맨 위 「AI 헬퍼 (상용)」】 시연본(레벨러 AI 헬퍼 — 시연)과 같은 화면의 상용 서비스. 박스 카드를 누르면 한줌 PAD와 똑같이 작업시작·박스전환·작업완료가 처리되어 불량검출 카메라 녹화와 실시간 흠집검사 영상이 돌아갑니다. 박스를 완료한 뒤 다음 박스를 아직 시작하지 않았으면 노란 경고와 「▶ 박스 N 시작」 버튼이 뜨고, 작업완료 후에는 다음 박스 시작 창이 바로 열립니다. 상단 「실시간 영상」 버튼으로 흠집검사(실시간) 화면을 엽니다. 기존 AI Helper for 레벨러는 그대로 둠(전용 브리지 leveler-pad-v3 사용). 바로가기 /leveler-helper', external: '/leveler-helper', badge: '상용', isNew: true, updated: '2026-12-08' },
  { key: 'leveler-ai-helper-prod', label: 'AI Helper for 레벨러', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨링 모니터링', desc: '레벨링 현장 작업자용 상용 AI 헬퍼 — 전부 실데이터(leveler-helper mode=state). 현재 작업(거래처·사양·박스 진행·장비 그림 위 텐션/부하/이송속도), 장비 셋팅값, 박스 전환, 추세·분석, 지난 작업을 한 화면에서. 평탄도/스크래치 불량 검출 시 팝업 자동 표출(15초 폴링). 과거 재생 ?asof=YYYY-MM-DD%20HH:MM:SS 지원. 읽기 전용(작업자 쓰기 동작 제외). 16:9 태블릿·한/영. 바로가기 /leveler-ai-helper-pro.html', external: '/leveler-ai-helper-pro.html', badge: '상용', isNew: true, updated: '2026-11-16' },
  { key: 'leveler-ai-helper-line', label: '레벨러 AI 헬퍼 (라인 도식)', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨링 모니터링', desc: 'AI Helper 교체용 새 화면(기존 서비스는 그대로). 맨 위에 ERP 소재 규격(두께·폭·중량·가공규격)과 장비 대조(✓ PORA 두께, ✓ 처음 코일경=중량·폭 계산, ✓ 절단 vs 가공규격, 이 코일로 가능한 장수), 그 아래 박스 선택 줄과 작업완료. 가운데 장비 그림 위에 지금 장비 값, 아래에 소재·가공규격·AI 최적값과 정상 범위 막대(지금 값 표시, 벗어나면 ▲▼ 주황/빨강). 오른쪽은 지금 철판 상태만: 방금 자른 장의 평탄 판정·판 단면(좌·중·우)·표면 흠집·10분 내 이상 장수, 이상이면 사진·영상·확인 기록. 소재 불일치·박스 미선택·가공규격 장수 도달 알림, AI 한 줄 안내. 장비 셋팅값 탭 맨 위에 소재·가공규격·AI 대비표. 작업 선택·작업 시작/박스 전환/작업완료(장수 확정·무게 검산)·추세·지난 작업 등 AI Helper 기능 모두 포함. 큰 글씨 16:9 태블릿·한/영. 바로가기 /leveler-ai-helper-line.html', external: '/leveler-ai-helper-line.html', badge: '신규', isNew: true, updated: '2026-11-19' },
  { key: 'leveler-ai-helper-v3', label: '레벨러 AI 헬퍼 v3 (라인 화면)', icon: '🧑‍🏭', category: '생산현장 도구', group: '레벨링 모니터링', desc: '기존 AI Helper for 레벨러와 별도로 운영하는 새 버전 — 현재 상태를 라인 그림(언코일러·레벨러·이송·절단·적재) 위 장비 화면 값으로 크게 표시: PORA 장력, 속도 설정, 이번 장 보낸 길이, 절단길이 설정 vs 지시, \'박스 N · M번째 장\'(박스 구간 안 PLC 절단 수). 계획 장수 도달·박스 미선택 경고, 박스 전환·작업완료 때 넣은 장수 확정·무게 검산, 작업 점검판 바로가기. 작업 시작·박스 전환·작업완료는 기존 헬퍼와 같은 방식(한줌 API). 16:9 태블릿·한/영. 바로가기 /leveler-ai-helper-v3.html', external: '/leveler-ai-helper-v3.html', badge: '신규', isNew: true, updated: '2026-11-19' },
  { key: 'leveling-coil-times', label: '레벨링 코일별 작업시간', icon: '⏱️', category: '생산현장 도구', group: '레벨링 모니터링', desc: '날짜를 고르면 그날 레벨링 코일별 시작~종료·작업시간(가동 / 세팅·교체·정지)·장수와 하루 시간대 막대를 한 표로 보여주는 단순 화면. 오늘은 1분마다 자동 갱신(진행 중 코일 표시). 실데이터(leveling-floor). 바로가기 /leveling-coil-times.html', external: '/leveling-coil-times.html', badge: '실데이터', isNew: true, updated: '2026-11-19' },
  { key: 'leveler-run-check', label: '레벨러 작업 점검판', icon: '🩺', category: '생산현장 도구', group: '레벨링 모니터링', desc: '작업하면서 옆에 띄워 두는 태블릿 점검판 — ① 설정 점검: 장비에 들어간 절단길이·속도·가감속·저속구간·인버터계수를 AI 추천값(같은 규격 잘 된 작업)·작업지시서와 나란히 비교해 맞음/올리기/내리기/지시와 다름으로 판정, 다르면 [설정 확인했음] 기록. ② 장비 상태: 실제 속도·인버터 부하(평소 범위)·1장 사이클·PORA 장력(판독 지연 경고). ③ 품질: 웨이브(판 모양 5mm 이상)·표면 흠집 의심 장 수, 마지막 판 단면 그림, 검출 목록 → 사진(흠집 위치 표시)·이 구간 영상·[실제 불량—뺐음]/[문제 없음] 기록. 새 불량은 상단 알림 띠+알림음(작업은 막지 않음). AI 한 줄 안내. 박스 N·몇 번째 장 표시. 한/영. 실데이터(leveler-helper·leveler-pad·leveling-rec·leveling-quality). 바로가기 /leveler-run-check.html', external: '/leveler-run-check.html', badge: '상용', isNew: true, updated: '2026-11-19' },
  { key: 'leveler-flatness-monitor', label: '레벨러 평탄도 모니터', icon: '📐', category: '생산현장 도구', group: '레벨링 모니터링', desc: '레벨러 AI 비전검사(레이저 v2) 실측 평탄도를 코일 단위로 한 화면에 — 코일을 고르면 종합 판정(정상/주의/불량)·검사 장수·불량(NG) 장수·불량률을 보고, [개요] 특징별(가장자리편차·활휨·단차·국부편차·잔류휨·들뜸) 최대값 vs 판정기준 막대, [박스별] 박스마다 검사장수·NG, [검출이력] 불량 검출 목록(박스·장·특징·점수 vs 기준), [특징·추세] 최근 장 점수 추세와 특징 평균/최대를 봅니다. 상단에서 최근 검출 데이터가 있는 코일을 바로 선택. flatness_plate·detection_alert 실데이터(leveler-flatness Edge Function). 바로가기 /leveler-flatness-monitor.html', external: '/leveler-flatness-monitor.html', badge: '실데이터', isNew: true, updated: '2026-11-18' },
  { key: 'leveling-floor-en', label: 'Leveling Floor Screen (English)', icon: '🖥️', category: '생산현장 도구', group: '레벨링 모니터링', desc: 'Landscape tablet screen for the leveling line on live data: today\'s job list with end-of-day outlook, current job (line flow, box progress, feed / load / tension / cycle gauges, refreshed every 15 s) and full detail of past jobs by date (PLC vs work-order sheet counts, load along the coil, tension OCR, same-thickness comparison).', external: '/leveling-floor-en.html', badge: '실데이터 연동', isNew: true, updated: '2026-10-15' },
  { key: 'leveling-floor-kr', label: '레벨링 현장 화면 (한국어)', icon: '🖥️', category: '생산현장 도구', group: '레벨링 모니터링', desc: '가로형 태블릿용 레벨링 현장 화면(실데이터) — 오늘 작업 목록과 17:40 마감 전망, 현재 작업(라인 흐름·박스 진행·이송/부하/텐션/사이클 게이지, 15초마다 갱신), 날짜별 지난 작업 상세(PLC↔작업지시 장수 대조·길이별 부하·텐션 OCR·같은 두께 비교).', external: '/leveling-floor-kr.html', badge: '실데이터 연동', isNew: true, updated: '2026-10-15' },
  { key: 'leveling-realtime-hmi', label: '레벨링 실시간 전체 데이터 (HMI 미러)', icon: '🖥️', category: '생산현장 도구', group: '레벨링 모니터링', desc: '레벨러 현장 HMI(초기운전화면) 실측 영상과 대조해 매핑한 LEVELING_DATA 테이블 19개 컬럼 전체를 5초마다 그대로 보여줍니다. P17 등 PLC 알람·인터록 코드는 현재 구조상 미수집이라 표시되지 않습니다.', external: '/leveling-realtime-hmi.html', badge: '실데이터 연동', updated: '2026-08-21' },
  { key: 'leveling-integrated-timeline', label: '레벨링 통합 타임라인', icon: '🧩', category: '생산현장 도구', group: '레벨링 모니터링', desc: '작업일자·코일을 고르면 ERP 작업지시서(거래처·사양·중량), 박스별 진행 간트, 가동률·변동계수 게이지, PLC 설정값, 사이클타임·속도 그래프, 이상 행정을 한 화면에서 시간순으로 봅니다. leveler-explore 실측 데이터. 텐션(DTC-3100)은 카메라 배포 후 연동 예정.', external: '/leveling-integrated-timeline.html', badge: '실데이터 연동', updated: '2026-09-01' },
  { key: 'leveling-plc-viewer', label: '레벨링 PLC 상세 조회', icon: '📡', category: '생산현장 도구', group: '레벨링 모니터링', desc: '코일(박스)을 선택하면 절단길이·가감속시간·행정별 사이클타임·속도(MPM)를 leveler-explore 실측 데이터 그대로 보여줍니다. DTC-3100 텐션값은 다음 단계에서 추가 예정.', external: '/leveling-plc-viewer.html', badge: '실데이터 연동', updated: '2026-08-21' },
  { key: 'leveling-line-nms', label: '레벨링 라인 통합 관제 (NMS)', icon: '🛰️', category: '생산현장 도구', group: '레벨링 모니터링', desc: 'ERP 작업지시서와 PLC 실측 텔레메트리를 관제센터 스타일 한 화면에 실시간으로 엮습니다. 라인 상태·진행률·라이브 파형·이상 알림·금일 타임라인을 20초 자동 갱신으로 보여줍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-14' },
  { key: 'leveling-summary-board', label: '레벨링 종합 현황판', icon: '🎚️', category: '생산현장 도구', group: '레벨링 모니터링', desc: 'ERP 작업지시서 × PLC 실측 × 텐션 OCR 데이터를 설비 흐름도(언코일러→레벨러→루프→샤링기→컨베이어) 위에 얹어 한 화면으로 요약해서 보여줍니다. 루프·샤링기·컨베이어는 개별 계측기가 없어 라인 가동 상태만 함께 표시합니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-10-02' },
  { key: 'leveling-stroke-monitor', label: '레벨링 공정 현황 모니터링', icon: '🧭', category: '생산현장 도구', group: '레벨링 모니터링', desc: '레벨링 PLC 행정(stroke) 로그를 코일·박스별 실시간 현황 → 절단 사양·이상행정 상세 → 변동계수·저속비율 등 통계 인사이트까지 3단계로 드릴다운합니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-14' },
  { key: 'leveling-process-dashboard', label: '레벨링 공정×ERP 통합 대시보드', icon: '🏭', category: '생산현장 도구', group: '레벨링 모니터링', desc: '하루치 레벨링 작업의 ERP 사양·가동 타임라인·부하율 비교·공정 리듬(이상 구간 탐지)·그린ERP 매출 동기화 여부를 한 화면에 모읍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-13' },
  { key: 'leveling-coil-detail', label: '레벨링 코일 상세분석', icon: '🧭', category: '생산현장 도구', group: '레벨링 모니터링', desc: '레벨링 라인에 코일ID가 태깅된 작업을 날짜·코일로 선택하면 시트 수 추정, 길이 정확도, 설비 부하, 박스별 현황을 보여줍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-12' },
  { key: 'leveling-coil-select', label: '레벨링 코일 선택 (DB 연동)', icon: '🧲', category: '생산현장 도구', group: '레벨링 모니터링', desc: '오늘자 LEVELLING 작업지시서를 leveler-explore(leveling_work_orders 모드)에서 실시간으로 불러와 코일을 고릅니다. 외부 레벨러 패드(osungsteel.servehttp.com/pad/leveling)의 "박스 1/2/3/4" 선택이 150/200/200/308장 세트와 안 맞아 헷갈리던 문제를 풀기 위해 새로 개발 중인 화면의 1단계이며, 조회만 하고 DB에 쓰지는 않습니다. 실데이터로 동작합니다.', external: '/leveling-coil-select.html', badge: '실데이터 연동', isNew: true, updated: '2026-10-02' },
  // 소분류: 작업현황 대시보드 (3개, 최신 8/12)
  { key: 'work-status-board-3', label: '작업현황 대시보드 3', icon: '🗓️', category: '생산현장 도구', group: '작업현황 대시보드', desc: '레벨링·슬리팅2·슬리팅1을 라인별 카드로 보여주는 반응형(PC/모바일) 대시보드입니다. 날짜 선택, 완료/작업중/예정 구분, 진행률 링, 오늘 완료 가능 예측을 실데이터로 보여줍니다. 로그인 없이 링크로 바로 열 수 있어 대표님도 접속해 볼 수 있습니다.', external: '/work-status-3.html', badge: '실데이터 연동', updated: '2026-08-12' },
  { key: 'work-status-board-2', label: '작업현황 대시보드 2', icon: '🗂️', category: '생산현장 도구', group: '작업현황 대시보드', desc: '레벨링·슬리팅2·슬리팅1을 라인별 보드로 보고, 라인마다 오늘 번 금액과 남은 작업을 오늘 안에 끝낼 수 있는지(평균 소요시간 기반 예측)까지 확인합니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-11' },
  { key: 'leveler-work-status', label: '작업현황 대시보드', icon: '📊', category: '생산현장 도구', group: '작업현황 대시보드', desc: '레벨러 시스템(레벨링·슬리팅1·슬리팅2) 작업현황을 날짜별로 봅니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-06' },
  // 소분류: 세퍼레이터 (2개, 최신 7/27)
  { key: 'separator-kiosk', label: '세퍼레이터 태블릿 키오스크', icon: '🖥️', category: '생산현장 도구', group: '세퍼레이터', desc: '슬리터2 현장에 배포된 실제 서비스로 이동합니다.', external: '/separator', badge: '현장 배포중', updated: '2026-07-27' },
  { key: 'separator-setup', label: '세퍼레이터 셋팅 계산기', icon: '📐', category: '생산현장 도구', group: '세퍼레이터', desc: '가공규격에 맞춰 스페이서 조합을 자동 계산합니다. (사무실용)', updated: '2026-07-27' },

  // ── 2. 통합 챗봇 (테스트) (1개, 9/28) ──────────────────────────────
  { key: 'ceo-chatbot-groq-test', label: '대표님 통합조회 챗봇 (Groq 테스트)', icon: '🤖', category: '통합 챗봇 (테스트)', desc: '작업지시서·생산실적·입출고·재고·미출고·미수금·대시보드 자동연동(그린ERP 미러)은 물론 레벨링·슬리팅 PLC 실측(속도·텐션·사이클타임)과 레벨러 시스템 자체 작업이력까지 자연어로 물어보면, Claude 대신 Groq(Qwen3.8-27B)가 tool-calling으로 필요한 테이블/DB를 직접 조회해서 답합니다. 비용·속도·답변품질을 비교해보는 프로토타입입니다.', external: '/ceo-chatbot-groq-test.html', badge: '실데이터 연동', updated: '2026-10-12' },

  // ── 3. 시스템 연동 (1개, 8/31) ──────────────────────────────────
  { key: 'dashboard-sync-monitor', label: '대시보드 자동연동 모니터링', icon: '🔗', category: '시스템 연동', desc: '그린ERP 작업지시서를 슬리팅 대시보드(servehttp.com)에 자동 등록하는 dashboard-instant-sync(RPA 대체)가 정상 동작 중인지, 오늘 몇 건이 자동 등록됐는지 실시간으로 보여줍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-31' },
  { key: 'dashboard-reconcile', label: 'ERP 대조', icon: '🧾', category: '시스템 연동', desc: '그린ERP 작업지시서와 슬리팅 대시보드 행을 날짜별로 비교해 내용이 다르거나, 중복이 의심되거나, 한쪽에만 있는 행만 보여줍니다. 읽기 전용이며 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-10-08' },

  // ── 4. 고객사 시연 (2개, 최신 8/9) ──────────────────────────────
  { key: 'customer-chatbot', label: '(주)대한강재 챗봇 (작업 현황·미수금·출고 여부)', icon: '💬', category: '고객사 시연', desc: '진행중/완료 건수, 미출고, 미수금, 코일별 상태 등을 자유롭게 물어보면 Claude가 실데이터를 근거로 자연어로 답합니다. 실제 /portal과 별개, 대한강재로 범위 고정.', badge: '실데이터 연동', updated: '2026-08-09' },
  { key: 'customer-order-tracker', label: '고객 주문 현황 트래커', icon: '📦', category: '고객사 시연', desc: '거래처를 선택하면 접수·작업지시·작업진행·작업완료·출고완료 5단계 진행상황을 한눈에 보여줍니다. 실제 /portal과 별개의 외부 시연용 프로토타입, 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-08-09' },

  // ── 5. 경영 · 재무 (2개, 최신 7/31) ──────────────────────────────
  { key: 'finance-lab', label: '자금관리 — 지출결의서 · 결재 · 일계표 (테스트)', icon: '🧾', category: '경영 · 재무', desc: '기존 엑셀 「미지급금(결제건)」 지출결의서와 「일계표」 양식을 그대로 옮긴 테스트 화면. ①지출결의서 작성(예금주 치면 지난 지급처 은행·계좌 자동, 지난 결의서 복사, 화면 전용 계정 칸, 엑셀과 같은 인쇄) ②휴대폰 결재함(실장→이사→대표 순서 결재·반려, 결재란 도장) ③일계표(기간/일별, 전일잔고·금일잔고 자동, 외상 회수 표시) ④월 손익 가안(결의서 계정별 자동 집계). 샘플 데이터·저장 안 됨. 바로가기 /finance-lab.html', external: '/finance-lab.html', badge: '샘플', isNew: true, updated: '2026-11-17' },
  { key: 'deposit-reconcile', label: '거래명세서 입금 확인', icon: '🧾', category: '경영 · 재무', desc: '기간을 정하고 매출 거래명세서 + 통장 거래내역 엑셀을 올리면 금액·거래처·시기를 맞춰 입금 여부를 자동 분류합니다. 장기 미입금 건만 따로 걸러볼 수 있습니다.', updated: '2026-07-31' },
  { key: 'cashflow-pnl', label: '계좌 손익 통합 대시보드', icon: '💰', category: '경영 · 재무', desc: '통장 거래내역을 업로드하면 그린ERP 매출(가공+고철)과 합쳐 월간 손익을 자동 계산합니다. 매출은 실데이터, 통장 내역은 화면에서만 계산(미저장)됩니다.', badge: '실데이터 연동', updated: '2026-07-31' },

  // ── 6. 창고 관리 (1개, 7/29) ──────────────────────────────────
  { key: 'warehouse-3d', label: '코일창고 3D 뷰어 · 출고관리', icon: '📦', category: '창고 관리', desc: '거래처별 보관 코일을 3D/평면도로 보고, 출고 처리까지 할 수 있는 실제 배포 서비스입니다.', external: '/warehouse-3d.html', badge: '현장 배포중', updated: '2026-07-29' },

  // ── 7. 설비 진단 (1개, 7/29) ──────────────────────────────────
  { key: 'incident-analysis', label: '장애 원인 분석 (AI)', icon: '🧯', category: '설비 진단', desc: 'PLC 이력·CCTV 데이터를 AI가 분석해 사고 원인을 30분 내로 규명합니다. 실제 슬리터 사고 사례로 만든 샘플입니다.', badge: '샘플', updated: '2026-07-29' },

  // ── 8. 영업 지원 (1개, 7/28) ──────────────────────────────────
  { key: 'sales-target', label: '영업대상 고객사 리스트', icon: '📋', category: '영업 지원', desc: '재고를 맡겨둔 거래처 중 최근 작업이 뜸한 곳을 자동으로 찾아줍니다. 실데이터로 동작합니다.', badge: '실데이터 연동', updated: '2026-07-28' },

  // ── 9. 주문접수 자동화 (5개, 가장 오래된 분류 · 최신 7/26) ──────────────
  { key: 'order-flow-v2', label: '신규서비스 통합흐름 (v2)', icon: '🔄', category: '주문접수 자동화', desc: '접수부터 배차·코일확정까지 전체 흐름을 한 화면에서 봅니다.', updated: '2026-07-26' },
  { key: 'field-confirm', label: '현장 코일확정', icon: '🚜', category: '주문접수 자동화', desc: '지게차 기사가 태블릿에서 코일을 확정합니다.', updated: '2026-07-26' },
  { key: 'fax-joborder', label: 'FAX 작업요청서 접수', icon: '📠', category: '주문접수 자동화', desc: '팩스로 온 작업요청서를 자동 인식해 초안을 만듭니다.', updated: '2026-07-26' },
  { key: 'kakao', label: '카카오톡 주문접수', icon: '💬', category: '주문접수 자동화', desc: '카카오톡 채널로 들어온 주문을 자동 접수합니다.', updated: '2026-07-25' },
  { key: 'ocr', label: 'OCR 문서인식', icon: '📄', category: '주문접수 자동화', desc: '주문서 이미지에서 텍스트를 자동으로 읽어냅니다.', updated: '2026-07-25' },
];

// 분류(category)마다 아이콘·강조색을 부여해 홈 화면에서 한눈에 구분되게 합니다.
// (기존 COLORS 토큰을 최대한 재사용하고, 없는 색만 새로 추가했습니다.)
const CATEGORY_META = {
  '라인 화면': { icon: '🛤️', accent: '#0369a1', accentBg: '#e0f2fe' },
  'AI 헬퍼 (상용)': { icon: '🧑‍🏭', accent: '#1a7f46', accentBg: '#e9f8f0' },
  '다크팩토리': { icon: '🌑', accent: '#0f172a', accentBg: '#e2e8f0' },
  '장관 시연': { icon: '🏛️', accent: '#1d4ed8', accentBg: '#e6edfc' },
  '레벨러 평탄도 (개발 PC)': { icon: '🧊', accent: '#c2410c', accentBg: '#fdeee4' },
  '업무 지원': { icon: '📬', accent: '#3672b0', accentBg: '#e6eef8' },
  '제품 시연': { icon: '🎬', accent: '#6b4fa0', accentBg: '#efe9f9' },
  '작업시간 분석': { icon: '⏱️', accent: '#1f7a8c', accentBg: '#e3f1f4' },
  '생산현장 도구': { icon: '🏭', accent: '#0e7c7b', accentBg: '#e3f4f3' },
  '통합 챗봇 (테스트)': { icon: '🤖', accent: '#6b4fa0', accentBg: '#efe9f9' },
  '시스템 연동': { icon: '🔗', accent: COLORS.blue, accentBg: COLORS.blueBg },
  '고객사 시연': { icon: '🎤', accent: '#a83e6b', accentBg: '#f8e8f0' },
  '경영 · 재무': { icon: '💰', accent: COLORS.amber, accentBg: COLORS.amberBg },
  '창고 관리': { icon: '📦', accent: '#c15a1f', accentBg: '#fbe9db' },
  '설비 진단': { icon: '🧯', accent: COLORS.red, accentBg: COLORS.redBg },
  '영업 지원': { icon: '📋', accent: COLORS.green, accentBg: COLORS.greenBg },
  '주문접수 자동화': { icon: '📥', accent: COLORS.steelLight, accentBg: COLORS.bg },
};

// "생산현장 도구" 내부 소분류(group)마다 붙이는 작은 아이콘.
const GROUP_ICONS = {
  '시스템 상태 모니터': '🖥️',
  '입출고 · 재고 관제': '🛰️',
  '슬리팅2 AI 헬퍼 · 모니터': '🤖',
  '테이퍼 텐션 원격 인식': '📟',
  '현장 조회 · 배정 도구': '🔍',
  '레벨링 모니터링': '📡',
  '작업현황 대시보드': '📊',
  '세퍼레이터': '📐',
};

// 카드 배지(badge) 문구별 색상 — 데이터 상태를 한눈에 구분합니다.
const BADGE_COLORS = {
  '실데이터 연동': { bg: COLORS.greenBg, color: COLORS.green },
  '실데이터 스냅샷': { bg: COLORS.blueBg, color: COLORS.blue },
  '현장 배포중': { bg: COLORS.blueBg, color: COLORS.blue },
  '샘플': { bg: COLORS.amberBg, color: COLORS.amber },
  '개발용': { bg: '#efe9f9', color: '#6b4fa0' },
};

// FAX 작업요청서 접수(No.13-1)와 현장 코일확정(No.13-2)은 하나의 흐름(초안 → 배차대기 → 배정완료)을
// 공유하므로, 두 화면이 같은 draft 목록을 보도록 상태를 여기서 관리합니다.
// 실제 개발 시에는 이 배열이 ERP2.0의 작업지시서 초안 테이블로 대체됩니다.
const INITIAL_JOBORDER_DRAFTS = [
  {
    id: 1, customer_name: '(주)대한강재', material: 'SGCC 0.75T', spec: '0.75 X 4 X C',
    qty_weight: '9,800', work_type: '슬리팅', due_date: '2026-07-27',
    source: 'FAX', sourceDoc: '작업요청서_대한강재_0725.jpg', confidence: 97,
    status: '배차대기', assigned_coil_id: null,
  },
];

function groupByCategory(items) {
  const order = [];
  const map = new Map();
  items.forEach((item) => {
    if (!map.has(item.category)) {
      map.set(item.category, []);
      order.push(item.category);
    }
    map.get(item.category).push(item);
  });
  return order.map((name) => ({ name, items: map.get(name) }));
}

// 카테고리 안을 한 번 더 group 필드로 묶습니다("생산현장 도구"처럼 항목이 많은 분류용).
// group이 없는 항목은 하나로 묶여 카테고리 헤더 아래 바로 카드 그리드로 나옵니다.
function groupByGroup(items) {
  const order = [];
  const map = new Map();
  items.forEach((item) => {
    const key = item.group || '';
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key).push(item);
  });
  return order.map((name) => ({ name, items: map.get(name) }));
}

// [딥링크] App.jsx가 ?lab=<키> 를 보고 currentPage를 'lab'로 보내주면, 여기서 같은 쿼리값을
// 읽어 곧바로 해당 프로젝트 화면을 연 상태로 시작합니다. 예: /?lab=sales-target
function getDeepLinkView() {
  try {
    const params = new URLSearchParams(window.location.search);
    const key = params.get('lab');
    if (key && PROJECTS.some((p) => p.key === key && !p.external)) return key;
  } catch { /* URLSearchParams 미지원 환경 방어 */ }
  return 'home';
}

// 서비스 카드 하나. badge 문구에 맞는 색을 BADGE_COLORS에서 찾고, isNew면 "NEW" 표시를 덧붙입니다.
function ProjectCard({ p, onOpen }) {
  const badgeStyle = p.badge ? (BADGE_COLORS[p.badge] || { bg: COLORS.greenBg, color: COLORS.green }) : null;
  return (
    <div className="op-project-card" style={p.thumb ? { ...styles.projectCard, flexWrap: 'wrap' } : styles.projectCard} onClick={() => onOpen(p)}>
      {p.thumb && <img src={p.thumb} alt="" loading="lazy" style={styles.cardThumb} />}
      <div style={styles.cardIconWrap}>{p.icon}</div>
      <div style={styles.cardBody}>
        <div style={styles.cardTitleRow}>
          <span style={styles.cardTitle}>{p.label}</span>
          {p.isNew && <span style={styles.cardBadgeNew}>NEW</span>}
          {p.badge && (
            <span style={{ ...styles.cardBadge, backgroundColor: badgeStyle.bg, color: badgeStyle.color }}>
              {p.badge}
            </span>
          )}
          {p.updated && <span style={styles.cardDate}>업데이트 {p.updated}</span>}
        </div>
        <div style={styles.cardDesc}>{p.desc}</div>
      </div>
      <div style={styles.cardArrow}>{p.external ? '↗' : '→'}</div>
    </div>
  );
}

function LabPage() {
  const [view, setView] = useState(getDeepLinkView); // 'home' | PROJECTS[].key (딥링크 있으면 그 화면)
  const [joborderDrafts, setJoborderDrafts] = useState(INITIAL_JOBORDER_DRAFTS);

  const createDraft = (payload) => {
    setJoborderDrafts((prev) => [
      ...prev,
      { id: Date.now(), status: '초안', assigned_coil_id: null, ...payload },
    ]);
  };
  const approveDraft = (id) => {
    setJoborderDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, status: '배차대기' } : d)));
  };
  const confirmCoil = (id, coilId, driverName) => {
    setJoborderDrafts((prev) => prev.map((d) => (d.id === id ? {
      ...d, status: '배정완료', assigned_coil_id: coilId,
      assigned_driver_name: driverName || null, confirmed_at: new Date().toISOString(),
    } : d)));
  };

  const openProject = (p) => {
    if (p.external) {
      window.open(p.external, '_blank', 'noopener');
      return;
    }
    setView(p.key);
  };

  const current = PROJECTS.find((p) => p.key === view) || null;
  const categories = groupByCategory(PROJECTS);

  return (
    <div style={styles.container}>
      <div style={styles.banner}>
        <span style={styles.bannerIcon}>🔬</span>
        <span>오성철강 연구실 — AI 도입계획안에서 제안한 신규 기능을 실제 개발 전에 UI로 먼저 체험해보는 공간입니다. 아래 화면들은 샘플 데이터로 동작하는 프로토타입입니다.</span>
      </div>

      {view === 'home' ? (
        <div style={styles.home}>
          {categories.map((cat) => {
            const meta = CATEGORY_META[cat.name] || {};
            const isProductionTools = cat.name === '생산현장 도구';
            const subgroups = isProductionTools ? groupByGroup(cat.items) : null;
            return (
              <div key={cat.name} style={{ ...styles.section, borderLeft: `4px solid ${meta.accent || COLORS.border}` }}>
                <div style={styles.sectionTitleRow}>
                  <span style={{ ...styles.sectionIconWrap, backgroundColor: meta.accentBg || COLORS.bg }}>{meta.icon}</span>
                  <span style={styles.sectionTitle}>{cat.name}</span>
                  <span style={styles.sectionCount}>{cat.items.length}개</span>
                </div>

                {isProductionTools ? (
                  <div style={styles.subgroupStack}>
                    {subgroups.map((g) => (
                      <div key={g.name || cat.name} style={styles.subgroupBlock}>
                        <div style={styles.subgroupTitle}>
                          <span>{GROUP_ICONS[g.name] || '•'}</span>
                          <span>{g.name}</span>
                          <span style={styles.subgroupCount}>{g.items.length}개</span>
                        </div>
                        <div style={styles.cardGrid}>
                          {g.items.map((p) => (
                            <ProjectCard key={p.key} p={p} onOpen={openProject} />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={styles.cardGrid}>
                    {cat.items.map((p) => (
                      <ProjectCard key={p.key} p={p} onOpen={openProject} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div>
          <div style={styles.backBar}>
            <button className="op-nav-btn" style={styles.backBtn} onClick={() => setView('home')}>← 연구실 홈</button>
            {current && (
              <span style={styles.backBarTitle}>{current.icon} {current.label}</span>
            )}
          </div>

          {view === 'ocr' && <OcrDocumentIntake />}
          {view === 'kakao' && <KakaoOrderChannel />}
          {view === 'fax-joborder' && (
            <FaxJoborderIntake drafts={joborderDrafts} onCreateDraft={createDraft} onApprove={approveDraft} />
          )}
          {view === 'field-confirm' && (
            <FieldCoilConfirm drafts={joborderDrafts} onConfirmCoil={confirmCoil} />
          )}
          {view === 'order-flow-v2' && (
            <OrderFlowV2 drafts={joborderDrafts} onCreateDraft={createDraft} onApprove={approveDraft} onConfirmCoil={confirmCoil} />
          )}
          {view === 'separator-setup' && <SeparatorSetupScreen />}
          {view === 'sales-target' && <SalesTargetCustomerList />}
          {view === 'customer-order-tracker' && <CustomerOrderTrackerScreen />}
          {view === 'customer-chatbot' && <CustomerChatbotScreen />}
          {view === 'incident-analysis' && <IncidentAnalysisSample />}
          {view === 'cashflow-pnl' && <CashFlowPnlDemo />}
          {view === 'deposit-reconcile' && <DepositReconcileDemo />}
          {view === 'leveler-work-status' && <LevelerWorkStatus />}
          {view === 'work-status-board-2' && <WorkStatusBoardV2 />}
          {view === 'leveling-coil-detail' && <LevelingCoilDetailScreen />}
          {view === 'leveling-process-dashboard' && <LevelingProcessDashboardScreen />}
          {view === 'leveling-stroke-monitor' && <LevelingStrokeMonitorScreen />}
          {view === 'leveling-line-nms' && <LevelingLineNmsScreen />}
          {view === 'leveling-summary-board' && <LevelingSummaryBoardScreen />}
          {view === 'coil-analysis' && <CoilAnalysisScreen />}
          {view === 'coil-ai-helper' && <CoilAiHelperScreen />}
          {view === 'coil-ai-helper-work' && <CoilAiHelperWorkScreen />}
          {view === 'dashboard-sync-monitor' && <DashboardSyncMonitorScreen />}
          {view === 'dashboard-reconcile' && <DashboardReconcileScreen />}
          {view === 'daily-briefing' && <DailyBriefingScreen />}
        </div>
      )}
    </div>
  );
}

const styles = {
  container: { padding: '28px 36px', backgroundColor: COLORS.bg, minHeight: '100vh' },
  banner: {
    background: COLORS.navyGradient, color: '#c8d3e2', padding: '18px 24px', borderRadius: '14px',
    fontSize: '14px', lineHeight: 1.6, marginBottom: '26px', display: 'flex', gap: '12px', alignItems: 'flex-start',
    boxShadow: COLORS.shadowMd,
  },
  bannerIcon: { fontSize: '18px', flexShrink: 0 },

  home: { display: 'flex', flexDirection: 'column', gap: '22px' },
  section: {
    backgroundColor: COLORS.white, borderRadius: '16px', padding: '18px 22px 22px',
    boxShadow: COLORS.shadowSm,
  },
  sectionTitleRow: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px' },
  sectionIconWrap: {
    width: '32px', height: '32px', borderRadius: '10px', display: 'flex', alignItems: 'center',
    justifyContent: 'center', fontSize: '16px', flexShrink: 0,
  },
  sectionTitle: {
    fontSize: '18px', fontWeight: 800, color: COLORS.navy, letterSpacing: '-0.01em',
  },
  sectionCount: { fontSize: '13px', color: COLORS.steelLight, fontWeight: 700, marginLeft: '2px' },

  subgroupStack: { display: 'flex', flexDirection: 'column', gap: '14px' },
  subgroupBlock: {
    backgroundColor: COLORS.bg, borderRadius: '12px', padding: '14px 16px',
  },
  subgroupTitle: {
    display: 'flex', alignItems: 'center', gap: '7px', fontSize: '14px', fontWeight: 800,
    color: COLORS.steel, marginBottom: '10px',
  },
  subgroupCount: { fontSize: '12px', color: COLORS.steelLight, fontWeight: 700 },

  cardGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '14px' },
  projectCard: {
    display: 'flex', alignItems: 'flex-start', gap: '16px', backgroundColor: COLORS.white,
    border: `1px solid ${COLORS.border}`, borderRadius: '16px', padding: '20px 20px 20px 18px',
    cursor: 'pointer', boxShadow: COLORS.shadowSm,
  },
  cardThumb: { width: '100%', aspectRatio: '2 / 1', objectFit: 'cover', borderRadius: '11px', display: 'block' },
  cardIconWrap: {
    width: '48px', height: '48px', borderRadius: '13px', backgroundColor: COLORS.accentSoft,
    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '24px', flexShrink: 0,
  },
  cardBody: { flex: 1, minWidth: 0 },
  cardTitleRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' },
  cardTitle: { fontSize: '17px', fontWeight: 800, color: COLORS.navy },
  cardDate: { fontSize: '12px', fontWeight: 700, color: '#9aa3b2', marginLeft: 'auto', whiteSpace: 'nowrap' },
  cardBadge: {
    fontSize: '11px', fontWeight: 800, color: COLORS.green, backgroundColor: COLORS.greenBg,
    padding: '3px 9px', borderRadius: '999px', letterSpacing: '0.01em',
  },
  cardBadgeNew: {
    fontSize: '11px', fontWeight: 800, color: '#ffffff', backgroundColor: COLORS.red,
    padding: '3px 9px', borderRadius: '999px', letterSpacing: '0.02em',
  },
  cardDesc: { fontSize: '14px', color: COLORS.steelLight, lineHeight: 1.5 },
  cardArrow: { fontSize: '18px', color: COLORS.steelLight, flexShrink: 0, marginTop: '4px' },

  backBar: { display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '22px' },
  backBtn: {
    padding: '11px 20px', borderRadius: '11px', border: `1px solid ${COLORS.border}`,
    backgroundColor: COLORS.white, color: COLORS.steel, fontWeight: 700, fontSize: '15px',
    cursor: 'pointer', fontFamily: 'inherit',
  },
  backBarTitle: { fontSize: '20px', fontWeight: 800, color: COLORS.navy },
};

export default LabPage;
