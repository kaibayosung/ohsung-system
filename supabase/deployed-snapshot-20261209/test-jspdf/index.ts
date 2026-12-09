Deno.serve(async (req) => {
  try {
    const { jsPDF } = await import("npm:jspdf@2.5.2");
    const doc = new jsPDF();
    doc.text("hello", 10, 10);
    const bytes = doc.output("arraybuffer");
    return new Response(JSON.stringify({ ok: true, size: bytes.byteLength }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String((err as Error)?.stack || err) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
