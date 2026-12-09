module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const startTime = Date.now();
  const {
    leadName = 'there',
    leadEmail,
    leadMessage,
    businessName = 'Apex Local Services',
    bookingUrl = 'https://cal.com/demo-booking'
  } = req.body || {};

  if (!leadEmail || !leadMessage) {
    return res.status(400).json({ error: 'leadEmail and leadMessage are required.' });
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    return res.status(500).json({ error: 'Missing GEMINI_API_KEY in Vercel settings.' });
  }

  const prompt = `You are a helpful, fast-responding front-desk specialist for "${businessName}".
A new customer named "${leadName}" just submitted this inquiry on our website:
"${leadMessage}"

Write a short, warm, human-sounding American English email reply (max 4 sentences).
1. Greet them by name and acknowledge their exact request.
2. Give a helpful, confident answer without making up fake prices.
3. Invite them to grab a quick slot on our calendar: ${bookingUrl}
4. Sign off as the ${businessName} Team.

Return ONLY valid JSON in this exact format:
{"subject": "Short relevant subject line", "body": "Full email reply text"}`;

  try {
    const aiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      }
    );

    const aiData = await aiRes.json();
    const rawText = aiData?.candidates?.[0]?.content?.parts?.[0]?.text || '';

    let subject = `Quick follow-up from ${businessName}`;
    let replyBody = `Hi ${leadName},\n\nThanks for reaching out to ${businessName}! We received your message and would love to help. You can pick a time that works best for you here: ${bookingUrl}\n\nBest,\n${businessName} Team`;

    try {
      const parsed = JSON.parse(rawText);
      if (parsed.subject) subject = parsed.subject;
      if (parsed.body) replyBody = parsed.body;
    } catch (_) {
      if (rawText.trim()) replyBody = rawText.trim();
    }

    let emailSent = false;
    let emailNote = 'Live AI Preview Ready';

    if (process.env.EMAIL_WEBHOOK_URL) {
      const mailRes = await fetch(process.env.EMAIL_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: leadEmail,
          subject,
          body: replyBody,
          senderName: businessName
        })
      });

      if (mailRes.ok) {
        emailSent = true;
        emailNote = 'Real email delivered instantly';
      } else {
        emailNote = 'AI Reply Ready (Email webhook failed)';
      }
    }

    return res.status(200).json({
      success: true,
      subject,
      reply: replyBody,
      emailSent,
      emailNote,
      responseTimeMs: Date.now() - startTime
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
};
