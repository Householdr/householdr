import { giveTokens } from '@householdr/auth';
import { answer, refusal } from '#lib/server/access-key.js';
import { allowsAssistants } from '#lib/server/assistant-addresses.js';
import { authContext } from '#lib/server/auth.js';
import { tokenRequest } from '#lib/server/token-request.js';
import type { RequestHandler } from './$types';

// Where an assistant's server gets the tokens of a connection (ADR-0053 §4, §5). It comes without an
// origin, which `takeTokenRequest` lets through as a type of its own; whatever has one is refused.
export const POST: RequestHandler = async ({ locals, request }) => {
  if (!allowsAssistants(locals)) return refusal(404, 'not-found');
  if (request.headers.has('origin')) return refusal(403, 'other-origin');
  if (request.headers.get('content-type') !== tokenRequest) return refusal(400, 'invalid_request');
  const result = await giveTokens(await authContext(), new URLSearchParams(await request.text()));
  if (result.ok) {
    return answer(200, {
      access_token: result.token,
      token_type: 'Bearer',
      expires_in: result.seconds,
      refresh_token: result.renewalToken,
    });
  }
  return result.error === 'limit' ? refusal(429, 'too-many-requests') : refusal(400, result.error);
};
