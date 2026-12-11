// AI assistant endpoint: SWITCHED OFF (G3, 2026-12-11).
//
// The previous version forwarded any request to Anthropic with no login
// check, so anyone on the internet could spend the account's credit, and
// there is no budget for it. It now refuses every request and never reads
// or uses ANTHROPIC_API_KEY. The old code is in git history (master before
// this commit). Do not restore it without adding a Supabase login check.
export default function handler(req, res) {
  return res.status(503).json({ error: "The AI assistant is switched off." });
}
