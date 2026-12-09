// Supabase Edge Function 편집기에 붙여넣으세요.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { Resend } from "https://esm.sh/resend@2.0.0"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
    if (!RESEND_API_KEY) {
      throw new Error('RESEND_API_KEY가 설정되지 않았습니다. Supabase Secrets를 확인해주세요.')
    }

    const resend = new Resend(RESEND_API_KEY)
    const { dateStr, todayData, monthlyData } = await req.json()

    if (!todayData || !monthlyData) {
       throw new Error('이메일 본문 데이터가 부족합니다.')
    }

    const emailHtml = `
      <div style="font-family: sans-serif; padding: 30px; background-color: #f4f7f9;">
        <h1 style="color: #1a365d;">🌟 오성철강 일일 브리핑 (${dateStr})</h1>
        <p style="font-size: 16px;">대표님, 금일(${dateStr}) 경영 현황을 보고드립니다.</p>

        <table width="100%" cellpadding="20" cellspacing="0" style="background: white; border-radius: 15px; margin: 30px 0; text-align: center; border: 1px solid #eee;">
          <tr>
            <td style="border-right: 1px solid #eee;"><p style="color:#2b6cb0; margin:0; font-weight:bold;">오늘 총 매출</p><h2 style="color:#2b6cb0; margin:10px 0; font-size:24px;">${todayData.sales.toLocaleString()} 원</h2></td>
            <td style="border-right: 1px solid #eee;"><p style="color:#c53030; margin:0; font-weight:bold;">오늘 총 비용</p><h2 style="color:#c53030; margin:10px 0; font-size:24px;">${todayData.expense.toLocaleString()} 원</h2></td>
            <td style="background-color:#f0fff4; border-radius:0 15px 15px 0;"><p style="color:#2f855a; margin:0; font-weight:bold;">오늘 영업이익</p><h2 style="color:#2f855a; margin:10px 0; font-size:28px;">${todayData.profit.toLocaleString()} 원</h2></td>
          </tr>
        </table>

        <div style="background: white; padding: 25px; border-radius: 15px; border: 1px solid #eee;">
          <h3 style="color: #2d3748; margin-top:0;">🎯 이번 달 매출 예측</h3>
          <p style="font-size: 16px;">현재 누적 매출: <strong>${(monthlyData.current/100000000).toFixed(1)}억 원</strong> (진도율 ${monthlyData.progress}%)</p>
          <p style="font-size: 18px; border-top: 2px solid #eee; padding-top: 15px;">월말 예상 매출: <strong style="color:#3182ce; font-size: 24px;">${(monthlyData.forecast/100000000).toFixed(1)}억 원</strong></p>
        </div>
        <p style="font-size: 12px; color: #718096; margin-top: 40px; text-align: center;">※ 본 메일은 오성철강 스마트 시스템에서 자동으로 발송되었습니다.</p>
      </div>
    `;

    const data = await resend.emails.send({
      from: '오성철강 브리핑 <onboarding@resend.dev>',
      to: ['kaibay@naver.com'],
      subject: `[🌟브리핑] ${dateStr} 오성철강 경영 현황 보고`,
      html: emailHtml,
    })

    console.log("이메일 전송 성공:", data);
    return new Response(JSON.stringify(data), { headers: { ...corsHeaders, "Content-Type": "application/json" } })

  } catch (error) {
    console.error("이메일 전송 실패:", error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } })
  }
})