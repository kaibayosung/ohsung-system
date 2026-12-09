// supabase/functions/admin-delete-account/index.ts
// 관리자가 직원/고객사 계정을 완전히 삭제하는 전용 Edge Function.
// staff_users/customer_users.id는 auth.users(id)를 ON DELETE CASCADE로 참조하므로,
// auth 사용자만 삭제하면 프로필 행(staff_users/customer_users)도 함께 삭제됩니다.
//
// 호출: { target_user_id }
// 응답: { ok: true }

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders() });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const callerToken = authHeader.replace("Bearer ", "");
    if (!callerToken) return json({ ok: false, error: "인증 토큰이 없습니다." }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: callerData, error: callerErr } = await admin.auth.getUser(callerToken);
    if (callerErr || !callerData?.user) return json({ ok: false, error: "인증에 실패했습니다." }, 401);

    const { data: callerStaff, error: staffErr } = await admin
      .from("staff_users").select("role, is_active").eq("id", callerData.user.id).maybeSingle();
    if (staffErr || !callerStaff || !callerStaff.is_active || callerStaff.role !== "admin") {
      return json({ ok: false, error: "관리자 계정만 계정을 삭제할 수 있습니다." }, 403);
    }

    const { target_user_id } = await req.json();
    if (!target_user_id) {
      return json({ ok: false, error: "target_user_id는 필수입니다." }, 400);
    }
    if (target_user_id === callerData.user.id) {
      return json({ ok: false, error: "본인 계정은 삭제할 수 없습니다." }, 400);
    }

    // staff_users.id / customer_users.id는 auth.users(id)를 ON DELETE CASCADE로
    // 참조하므로, auth 사용자를 지우면 프로필 행도 함께 삭제됩니다.
    const { error: delErr } = await admin.auth.admin.deleteUser(target_user_id);
    if (delErr) return json({ ok: false, error: delErr.message }, 400);

    return json({ ok: true });
  } catch (e) {
    return json({ ok: false, error: e?.message || "알 수 없는 오류가 발생했습니다." }, 500);
  }
});
