const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const GAS_MAILER = "https://script.google.com/macros/s/AKfycbye-xELGGGRd-dj5MKcR63rGxCsl7sWu7la0svM69rrBAc5NNyz4Pc26mkGxGbLRXG0-g/exec";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function buildFallbackAI(lead: { name: string; service: string }, profile: Record<string, string>) {
  const biz = profile.business_name || "Our Team";
  const booking = profile.booking_url || "";
  const bookLine = booking ? `You can grab a quick slot here: ${booking}` : "Reply with a good time and we will call you right away.";
  const first = (lead.name || "there").split(" ")[0];
  const srv = lead.service || "your request";

  return {
    lead_score: 88,
    est_value: profile.industry === "roofing" ? 8500 : profile.industry === "solar" ? 14000 : profile.industry === "dental" ? 2800 : 1200,
    ai_email_subject: `Quick follow-up on ${srv} — ${biz}`,
    ai_email_body: `Hi ${first},\n\nThanks for reaching out to ${biz} about ${srv}. We received your request and have availability to help right away.\n\n${bookLine}\n\nBest,\n${biz}`,
    ai_sms_body: `Hi ${first}, this is ${biz}! Just saw your request about ${srv}. ${booking ? `Grab a time here: ${booking}` : "Want a quick 2-min call now?"}`,
    ai_whatsapp_body: `Hi ${first} 👋 Thanks for contacting ${biz} regarding ${srv}. ${bookLine}`,
    ai_voicemail_script: `Hi ${first}, this is ${biz} calling right back about ${srv}. I just sent you a quick text and email so we can get you taken care of today.`,
    ai_drip_day1: `Hi ${first}, just checking in from ${biz} — still need help with ${srv}? ${bookLine}`,
    ai_drip_day2: `Hi ${first}, we have two openings left this week at ${biz} for ${srv}. Reply YES if you want us to hold one.`,
    ai_drip_day3: `Hi ${first}, closing the loop from ${biz} on ${srv}. Whenever you are ready, just reply here and we will prioritize you.`,
  };
}

async function generateWithGemini(lead: { name: string; service: string }, profile: Record<string, string>) {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return buildFallbackAI(lead, profile);

  const prompt = `You are an elite Speed-to-Lead conversion specialist for "${profile.business_name}" (industry: ${profile.industry}, tone: ${profile.ai_tone}).
Booking link: "${profile.booking_url || "Ask them to reply with a good time"}".
Incoming lead: Name="${lead.name}", Request="${lead.service}".
Return ONLY valid JSON with these exact keys:
lead_score (integer 60-99), est_value (integer USD estimate), ai_email_subject, ai_email_body, ai_sms_body (under 155 chars), ai_whatsapp_body, ai_voicemail_script (20 seconds), ai_drip_day1, ai_drip_day2, ai_drip_day3.`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      }
    );
    if (!res.ok) return buildFallbackAI(lead, profile);
    const data = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = JSON.parse(raw);
    return { ...buildFallbackAI(lead, profile), ...parsed };
  } catch {
    return buildFallbackAI(lead, profile);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const t0 = Date.now();
  try {
    const url = new URL(req.url);
    const body = await req.json().catch(() => ({}));
    const uid = String(url.searchParams.get("uid") || body.uid || "").trim();
    const key = String(url.searchParams.get("key") || body.key || "").trim();

    if (!uid || !key) return json({ error: "Missing uid or key" }, 401);

    const sbUrl = Deno.env.get("SUPABASE_URL")!;
    const sbKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const sbHeaders = {
      apikey: sbKey,
      Authorization: `Bearer ${sbKey}`,
      "Content-Type": "application/json",
    };

    const pRes = await fetch(`${sbUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=*`, { headers: sbHeaders });
    const profiles = await pRes.json();
    const profile = Array.isArray(profiles) ? profiles[0] : null;
    if (!profile || profile.webhook_secret !== key) {
      return json({ error: "Invalid webhook credentials" }, 401);
    }

    if (profile.plan === "free" && profile.leads_used >= profile.leads_limit) {
      return json({ error: "Free trial limit reached (5/5 leads). Upgrade to Pro to continue 24/7 automation." }, 402);
    }

    const leadName = String(body.lead_name || body.name || body.full_name || "New Prospect").trim();
    const leadEmail = String(body.lead_email || body.email || "").trim();
    const leadPhone = String(body.lead_phone || body.phone || body.phone_number || "").trim();
    const serviceNeeded = String(body.service_needed || body.service || body.message || "General Inquiry").trim();
    const source = String(body.source || "webhook").trim();

    const ai = await generateWithGemini({ name: leadName, service: serviceNeeded }, profile);

    let emailSent = false;
    const resendKey = Deno.env.get("RESEND_API_KEY");
    const fromEmail = Deno.env.get("RESEND_FROM") || "LeadFlash AI <onboarding@resend.dev>";
    if (resendKey && leadEmail) {
      try {
        const er = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: fromEmail,
            to: [leadEmail],
            reply_to: profile.notification_email || profile.email,
            subject: ai.ai_email_subject,
            text: ai.ai_email_body,
          }),
        });
        emailSent = er.ok;
      } catch {
        emailSent = false;
      }
    } else if (leadEmail) {
      try {
        const gr = await fetch(GAS_MAILER, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({
            name: leadName,
            email: leadEmail,
            industry: profile.industry,
            inquiry: serviceNeeded,
            businessName: profile.business_name,
            subject: ai.ai_email_subject,
            message: ai.ai_email_body,
          }),
        });
        emailSent = gr.ok;
      } catch {
        emailSent = false;
      }
    }

    let smsSent = false;
    if (profile.twilio_sid && profile.twilio_token && profile.twilio_from && leadPhone) {
      try {
        const form = new URLSearchParams({
          To: leadPhone,
          From: profile.twilio_from,
          Body: ai.ai_sms_body,
        });
        const tr = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${profile.twilio_sid}/Messages.json`,
          {
            method: "POST",
            headers: {
              Authorization: "Basic " + btoa(`${profile.twilio_sid}:${profile.twilio_token}`),
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: form.toString(),
          }
        );
        smsSent = tr.ok;
      } catch {
        smsSent = false;
      }
    }

    const responseMs = Date.now() - t0;

    const insertRes = await fetch(`${sbUrl}/rest/v1/leads`, {
      method: "POST",
      headers: { ...sbHeaders, Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: profile.id,
        lead_name: leadName,
        lead_email: leadEmail,
        lead_phone: leadPhone,
        service_needed: serviceNeeded,
        source,
        status: "replied",
        lead_score: Number(ai.lead_score) || 85,
        est_value: Number(ai.est_value) || 0,
        ai_email_subject: ai.ai_email_subject,
        ai_email_body: ai.ai_email_body,
        ai_sms_body: ai.ai_sms_body,
        ai_whatsapp_body: ai.ai_whatsapp_body,
        ai_voicemail_script: ai.ai_voicemail_script,
        ai_drip_day1: ai.ai_drip_day1,
        ai_drip_day2: ai.ai_drip_day2,
        ai_drip_day3: ai.ai_drip_day3,
        email_sent: emailSent,
        sms_sent: smsSent,
        response_ms: responseMs,
      }),
    });

    const saved = await insertRes.json();

    await fetch(`${sbUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(profile.id)}`, {
      method: "PATCH",
      headers: sbHeaders,
      body: JSON.stringify({ leads_used: (profile.leads_used || 0) + 1 }),
    });

    return json({
      ok: true,
      lead_id: Array.isArray(saved) ? saved[0]?.id : null,
      response_ms: responseMs,
      email_sent: emailSent,
      sms_sent: smsSent,
      lead_score: ai.lead_score,
      est_value: ai.est_value,
      ai,
    });
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});
