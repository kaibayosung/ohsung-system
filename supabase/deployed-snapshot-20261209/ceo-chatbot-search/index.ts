// ceo-chatbot-search Edge Function
// 대표님 통합조회 챗봇(Groq 테스트)이 Groq의 tool-calling으로 실제 그린ERP 미러 테이블을
// "필요한 만큼만" 조회할 수 있게 해주는 화이트리스트 조회 엔드포인트.
// work-status-public/ceo-overview-public과 같은 패턴: 서비스 롤로 조회, 읽기 전용, 링크만 있으면
// 로그인 없이 호출 가능(verify_jwt:false) — 대신 아래 TOOLS에 없는 테이블/컴럼은 애초에 쿼리할 수 없음.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const MAX_ROWS = 30;

function corsHeaders() {
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
  };
}

function clampLimit(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 10;
  return Math.min(MAX_ROWS, Math.floor(v));
}

// 각 tool = 조회 가능한 테이블 1개 + 허용된 필터 컴럼만. 임의 SQL/임의 컴럼 조회는 불가능하게
// 화이트리스트로 막아둡 (챗봇이 스코프 밖 데이터를 요청해도 여기서 걸러짐).
const TOOLS: Record<string, {
  table: string;
  select: string;
  orderBy: string;
  ascending?: boolean;
  filters: (args: any, q: any) => any;
}> = {
  search_joborders: {
    table: "greenp_joborders",
    select: "joborder_no, joborder_date, company_name, work_type, status, priority, memo",
    orderBy: "joborder_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      if (a.work_type) q = q.eq("work_type", a.work_type);
      if (a.status) q = q.eq("status", a.status);
      if (a.date_from) q = q.gte("joborder_date", a.date_from);
      if (a.date_to) q = q.lte("joborder_date", a.date_to);
      return q;
    },
  },
  search_joborder_detail: {
    table: "greenp_joborder_detail",
    select: "joborder_no, joborder_date, company_name, work_type, product_name, spec, original_weight, used_weight, unit_price, amount",
    orderBy: "joborder_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      if (a.product_name) q = q.ilike("product_name", `%${a.product_name}%`);
      if (a.joborder_no) q = q.eq("joborder_no", a.joborder_no);
      if (a.date_from) q = q.gte("joborder_date", a.date_from);
      if (a.date_to) q = q.lte("joborder_date", a.date_to);
      return q;
    },
  },
  search_unshipped: {
    table: "greenp_unshipped",
    select: "company_name, product_name, spec, original_weight, production_date, description",
    orderBy: "production_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      return q;
    },
  },
  search_receivables: {
    table: "greenp_receivables",
    select: "company_name, amount",
    orderBy: "amount",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      return q;
    },
  },
  search_production: {
    table: "greenp_production",
    select: "slip_no, slip_date, company_name, work_type, amount, qty, outsourcing_company, memo",
    orderBy: "slip_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      if (a.work_type) q = q.eq("work_type", a.work_type);
      if (a.date_from) q = q.gte("slip_date", a.date_from);
      if (a.date_to) q = q.lte("slip_date", a.date_to);
      return q;
    },
  },
  search_inbound: {
    table: "greenp_inbound",
    select: "inbound_no, inbound_date, company_name, product_name, spec, weight, length_m",
    orderBy: "inbound_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      if (a.date_from) q = q.gte("inbound_date", a.date_from);
      if (a.date_to) q = q.lte("inbound_date", a.date_to);
      return q;
    },
  },
  search_outbound: {
    table: "greenp_outbound",
    select: "outbound_no, outbound_date, work_date, company_name, product_name, spec, weight, qty, description",
    orderBy: "outbound_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("company_name", `%${a.company}%`);
      if (a.date_from) q = q.gte("outbound_date", a.date_from);
      if (a.date_to) q = q.lte("outbound_date", a.date_to);
      return q;
    },
  },
  search_inventory: {
    table: "greenp_inventory",
    select: "customer_name, product_name, spec, original_weight, remaining_weight, received_date, length_m",
    orderBy: "received_date",
    ascending: false,
    filters: (a, q) => {
      if (a.company) q = q.ilike("customer_name", `%${a.company}%`);
      if (a.spec) q = q.ilike("spec", `%${a.spec}%`);
      return q;
    },
  },
  search_customers: {
    table: "greenp_customers",
    select: "name",
    orderBy: "name",
    ascending: true,
    filters: (a, q) => {
      if (a.name_fragment) q = q.ilike("name", `%${a.name_fragment}%`);
      return q;
    },
  },
  search_dashboard_sync: {
    table: "dashboard_sync_runs",
    select: "run_at, date, mode, header_count, new_count, skipped_count, committed_count, ok, error",
    orderBy: "run_at",
    ascending: false,
    filters: (a, q) => {
      if (a.date) q = q.eq("date", a.date);
      return q;
    },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  try {
    const body = await req.json();
    const tool = body?.tool;
    const args = body?.args || {};
    const def = TOOLS[tool];
    if (!def) {
      return new Response(
        JSON.stringify({ ok: false, error: `알 수 없는 tool입니다: ${tool}. 사용 가능: ${Object.keys(TOOLS).join(", ")}` }),
        { status: 400, headers: corsHeaders() },
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const supabase = createClient(supabaseUrl!, serviceKey!);

    const limit = clampLimit(args.limit);
    let q = supabase.from(def.table).select(def.select);
    q = def.filters(args, q);
    q = q.order(def.orderBy, { ascending: !!def.ascending }).limit(limit);

    const { data, error } = await q;
    if (error) throw new Error(error.message);

    return new Response(
      JSON.stringify({ ok: true, tool, rowCount: (data || []).length, truncated: (data || []).length >= limit, rows: data || [] }),
      { headers: corsHeaders() },
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ ok: false, error: String((e as Error)?.message || e) }),
      { status: 500, headers: corsHeaders() },
    );
  }
});
