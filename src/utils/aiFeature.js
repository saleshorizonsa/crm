// AI features (chat button + forecast summary) are switched OFF.
//
// G3, 2026-12-11: /api/ai-assistant was an open proxy (no login check) that
// spent Anthropic credit, and there is no budget for it. To turn the AI back
// on: set this to true AND restore api/ai-assistant.js from git history AND
// add a login check to that endpoint first.
export const AI_ENABLED = false;
