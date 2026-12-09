import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

// spec은 "0.75X4XC" 같은 형식입니다. 첫 번째 X 앞까지가 두께(mm)입니다.
// 가운데 값(폭)은 대부분 "4" 같은 플레이스홀더로 찍혀 있어 신뢰할 수 없어 사용하지 않습니다.
function parseThickness(spec: string | null): number | null {
  if (!spec) return null;
  const first = String(spec).split(/x/i)[0];
  const v = parseFloat(first);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const url = new URL(req.url);
    const company = url.searchParams.get("company")?.trim() || "";
    const thicknessParam = url.searchParams.get("thickness");
    const thicknessRaw = thicknessParam !== null && thicknessParam !== "" ? parseFloat(thicknessParam) : null;
    const thickness = thicknessRaw !== null && Number.isFinite(thicknessRaw) ? Math.round(thicknessRaw * 100) / 100 : null;

    if (!company && thickness === null) {
      return jsonResponse({ ok: false, error: "거래처명 또는 두께 중 하나는 입력해야 합니다." }, 400);
    }
    if (thicknessParam !== null && thicknessParam !== "" && thickness === null) {
      return jsonResponse({ ok: false, error: "두께는 숫자여야 합니다." }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    let query = supabase
      .from("greenp_inventory")
      .select("product_code, customer_name, product_name, spec, original_weight, remaining_weight, received_date, company_code, length_m, memo")
      .gt("remaining_weight", 0)
      .order("received_date", { ascending: false })
      .limit(500);

    if (company) {
      query = query.ilike("customer_name", `%${company}%`);
    }

    const { data, error } = await query;
    if (error) {
      return jsonResponse({ ok: false, error: error.message }, 500);
    }

    let rows = data || [];

    // 두께는 소수점 2자리까지 정확히 일치하는 것만 허용합니다(예: 0.75 검색 시 0.76은 제외).
    if (thickness !== null) {
      rows = rows.filter((r) => {
        const t = parseThickness(r.spec as string | null);
        return t !== null && t === thickness;
      });
    }

    rows = rows.slice(0, 100);

    return jsonResponse({
      ok: true,
      company: company || null,
      thickness,
      rowCount: rows.length,
      rows,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String((err as Error)?.message || err) }, 500);
  }
});
