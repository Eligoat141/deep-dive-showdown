// Vercel serverless function: keeps OPENAI_API_KEY on the server.
const recentRequests = new Map();
const { judgeAnswer } = require('../lib/answer-judge');
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: 'AI validator is not configured' });
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now();
  const recent = (recentRequests.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 20) return res.status(429).json({ error: 'Please slow down and try again in a minute.' });
  recent.push(now); recentRequests.set(ip, recent);
  const body = req.body || {};
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
  if (!prompt || !answer || prompt.length > 240 || answer.length > 100 || /[\u0000-\u001f]/.test(prompt + answer)) {
    return res.status(400).json({ error: 'Invalid prompt or answer' });
  }
  try {
    const verdict = await judgeAnswer(prompt, answer);
    return res.status(200).json({
      valid: verdict.valid,
      canonical_answer: verdict.canonical,
      rarity: verdict.rarity,
      rarity_band: verdict.rarity_band,
      rarity_label: verdict.rarity_label,
      reason: verdict.reason,
      correction: verdict.correction,
      correction_confidence: verdict.correction_confidence
    });
  } catch (error) {
    console.error('Answer validation failed:', error.message);
    return res.status(502).json({ error: 'AI validation temporarily unavailable' });
  }
};