// 사용 완료(2026-11-19) — 비활성화. 추가한 색인: LEVELING_DATA(idx_ld_coil_ts, idx_ld_ts), inference_score_log(idx_isl_coil_cam_cap),
// detection_alert(idx_da_coil_cap), erp_data(idx_erp_product, idx_erp_workdate), plc_data(idx_plc_ts, idx_plc_coil_ts)
Deno.serve(() => Response.json({ ok: false, disabled: true }, { status: 410 }));
