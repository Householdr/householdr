import { answer, refusal } from '#lib/server/access-key.js';
import { aboutTokens, allowsAssistants } from '#lib/server/assistant-addresses.js';
import type { RequestHandler } from './$types';

// Where an assistant asks for tokens, and how (ADR-0053 §5).
export const GET: RequestHandler = ({ locals, url }) =>
  allowsAssistants(locals) ? answer(200, aboutTokens(url.origin)) : refusal(404, 'not-found');
