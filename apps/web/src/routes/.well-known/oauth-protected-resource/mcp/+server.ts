import { answer, refusal } from '#lib/server/access-key.js';
import { aboutResource, allowsAssistants } from '#lib/server/assistant-addresses.js';
import type { RequestHandler } from './$types';

// What the MCP server is, and who gives tokens for it (ADR-0053 §5).
export const GET: RequestHandler = ({ locals, url }) =>
  allowsAssistants(locals) ? answer(200, aboutResource(url.origin)) : refusal(404, 'not-found');
