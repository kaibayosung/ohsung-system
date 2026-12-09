// supabase/functions/admin-create-account/index.ts
//
// 신규 계정(내부 직원 또는 고객사 포털) 생성 전용 Edge Function.
// auth.users를 실제로 생성하는 작업은 anon key로는 불가능(관리자 권한 필요)하므로
// 이 함수에서만 SUPABASE_SERVICE_ROLE_KEY를 사용합니다.
//
// 반드시 지켜야 할 것: 호출자가 staff_users에서 role='admin' && is_active=true 인지
// 먼저 검증한 뒤에만 계정을 생성합니다.
//
// 호출 방법 (클라이언트에서 supabase.functions.invoke('admin-create-account', ...)):
//   { type: 'staff', email, name, role }                         // role: 'admin' | 'staff' — 기존과 동일(이메일 필수, 임시비번 자동생성)
//   { type: 'customer', login_id, password, company_name, contact_name, phone, email? }
//     — 고객사는 이메일이 없는 경우가 많아 login_id(아이디)+password(관리자가 직접 지정)로 생성.
//       실제 Supabase Auth의 email 필드는 내부적으로 `${login_id}@ohsungportal.local` 로 생성되고,
//       고객사 로그인 화면은 이 규칙으로 동일하게 변환해 signInWithPassword를 호출합니다.
//       email 필드는 선택사항으로, 실제 연락용 이메일이 있으면 customer_users.email에 별도 저장합니다.
//
// 응답: { ok: true, userId } — staff 생성 시에는 tempPassword도 함께 반환(1회성 노출).

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const LOGIN_ID_DOMAIN = "ohsungportal.local";
const LOGIN_ID_RE = /^[a-zA-Z0-9._-]{3,30}$/;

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

function randomTempPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let pw = "";
  for (let i = 0; i < 10; i++) pw += chars.charAt(Math.floor(Math.random() * chars.length));
  return pw;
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
      .from("staff_users")
      .select("role, is_active")
      .eq("id", callerData.user.id)
      .maybeSingle();
    if (staffErr || !callerStaff || !callerStaff.is_active || callerStaff.role !== "admin") {
      return json({ ok: false, error: "관리자 계정만 신규 계정을 생성할 수 있습니다." }, 403);
    }

    const body = await req.json();
    const { type } = body;
    if (!type) return json({ ok: false, error: "type은 필수입니다." }, 400);

    if (type === "staff") {
      const { email, name, role } = body;
      if (!email || !name || !["admin", "staff"].includes(role)) {
        return json({ ok: false, error: "email, name, role(admin|staff)은 필수입니다." }, 400);
      }
      const tempPassword = randomTempPassword();
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email, password: tempPassword, email_confirm: true,
      });
      if (createErr || !created?.user) {
        return json({ ok: false, error: createErr?.message || "계정 생성에 실패했습니다." }, 400);
      }
      const newUserId = created.user.id;
      const { error: insertErr } = await admin
        .from("staff_users")
        .insert({ id: newUserId, email, name, role, is_active: true });
      if (insertErr) {
        await admin.auth.admin.deleteUser(newUserId);
        return json({ ok: false, error: insertErr.message }, 400);
      }
      return json({ ok: true, userId: newUserId, tempPassword });
    }

    if (type === "customer") {
      const { login_id, password, company_name, contact_name, phone, email } = body;
      if (!login_id || !LOGIN_ID_RE.test(login_id)) {
        return json({ ok: false, error: "아이디는 영문/숫자/.-_ 3~30자로 입력해주세요." }, 400);
      }
      if (!password || String(password).length < 4) {
        return json({ ok: false, error: "비밀번호는 4자 이상 입력해주세요." }, 400);
      }
      if (!company_name) {
        return json({ ok: false, error: "company_name은 필수입니다." }, 400);
      }
      const authEmail = `${login_id.toLowerCase()}@${LOGIN_ID_DOMAIN}`;
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: authEmail, password, email_confirm: true,
      });
      if (createErr || !created?.user) {
        const msg = (createErr?.message || "").includes("already been registered")
          ? "이미 사용중인 아이디입니다."
          : (createErr?.message || "계정 생성에 실패했습니다.");
        return json({ ok: false, error: msg }, 400);
      }
      const newUserId = created.user.id;
      const { error: insertErr } = await admin
        .from("customer_users")
        .insert({ id: newUserId, login_id: login_id.toLowerCase(), email: email || null, company_name, contact_name, phone, is_active: true });
      if (insertErr) {
        await admin.auth.admin.deleteUser(newUserId);
        const msg = insertErr.message.includes("duplicate") ? "이미 사용중인 아이디입니다." : insertErr.message;
        return json({ ok: false, error: msg }, 400);
      }
      return json({ ok: true, userId: newUserId });
    }

    return json({ ok: false, error: "type은 staff 또는 customer여야 합니다." }, 400);
  } catch (e) {
    return json({ ok: false, error: e?.message || "알 수 없는 오류가 발생했습니다." }, 500);
  }
});
