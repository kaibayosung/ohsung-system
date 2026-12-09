// supabase/functions/admin-reset-password/index.ts
// 관리자가 직원/고객사 계정의 비밀번호를 직접 재설정하는 전용 Edge Function.
// 이메일이 없는 아이디 기반 고객사 계정은 '비밀번호 찾기' 메일 발송이 불가능하므로
// 관리자가 이 기능으로 직접 새 비번을 설정해줍니다.
//
// 호출: { target_user_id, new_password }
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
      return json({ ok: false, error: "관리자 계정만 비밀번호를 재설정할 수 있습니다." }, 403);
    }

    const { target_user_id, new_password } = await req.json();
    if (!target_user_id || !new_password || String(new_password).length < 4) {
      return json({ ok: false, error: "target_user_id, new_password(4자 이상)은 필수입니다." }, 400);
    }

    const { error: updErr } = await admin.auth.admin.updateUserById(target_user_id, { password: new_password });
    if (updErr) return json({ ok: false, error: updErr.message }, 400);

    return json({ ok: true });
  } catch (e) {
    return json({ ok: false, error: e?.message || "알 수 없는 오류가 발생했습니다." }, 500);
  }
});
