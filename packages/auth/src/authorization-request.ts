import { assistantWith, type Assistant } from './assistants';

// What an assistant asks our page with, and the answer it gets back through the browser (ADR-0053 §2,
// §4). Reading it changes nothing.

/** The only address a connection works on (ADR-0053 §1), as the assistant names it. */
export const connectionResource = (origin: string) => `${origin}/mcp`;

/** What an assistant asks, once all of it was checked. */
export interface AuthorizationRequest {
  assistant: Assistant;
  /** What it proves later that it is the one that asked (PKCE, `S256`). */
  challenge: string;
  /** What it gets back as it was; null if it sent none. */
  state: string | null;
}

type AuthorizationRequestResult =
  | { ok: true; request: AuthorizationRequest }
  /** No app that we know, at its own return address: our page says so and leads nowhere else. */
  | { ok: false; error: 'unknown-app' }
  /** An assistant that we know asked something else: the browser goes back to it, at `to`. */
  | { ok: false; error: 'refused'; to: string };

/** A SHA-256 hash in base64url, which is what `S256` makes of the proof. */
const challengeForm = /^[\w-]{43}$/;

/**
 * The longest state we take, as an address writes it: in there, an "é" is six characters. More than an
 * assistant's own takes, and the cookie of a sign-in (§3) still fits in the 4 kB that browsers keep.
 */
const longestState = 2048;

const lengthInAddress = (state: string) => new URLSearchParams({ state }).toString().length;

/** The value of a field that was sent once; null without it, or if it was sent more often. */
export const single = (fields: URLSearchParams, name: string) => {
  const [value, ...more] = fields.getAll(name);
  return value !== undefined && more.length === 0 ? value : null;
};

/** Whether none of the fields `names` was sent twice (RFC 6749 §3.1, §3.2). */
export const once = (fields: URLSearchParams, names: readonly string[]) =>
  names.every((name) => fields.getAll(name).length <= 1);

/** Where the browser goes back to with `answer`: every one names us, errors included (§4). */
export function assistantAnswer(
  { assistant, state }: Pick<AuthorizationRequest, 'assistant' | 'state'>,
  answer: { code: string } | { error: string },
  origin: string,
): string {
  const to = new URL(assistant.returnTo);
  for (const [name, value] of Object.entries(answer)) to.searchParams.set(name, value);
  if (state !== null) to.searchParams.set('state', state);
  to.searchParams.set('iss', origin);
  return to.href;
}

/** What our page's address has for `request`, and nothing more, for the same one to be read again. */
export const authorizationFields = ({ assistant, challenge, state }: AuthorizationRequest) =>
  new URLSearchParams({
    response_type: 'code',
    client_id: assistant.clientId,
    redirect_uri: assistant.returnTo,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(state !== null && { state }),
  });

/** Reads what the address of our page, on the instance at `origin`, was opened with. */
export function readAuthorizationRequest(
  fields: URLSearchParams,
  origin: string,
): AuthorizationRequestResult {
  const assistant = assistantWith(single(fields, 'client_id'));
  if (!assistant || single(fields, 'redirect_uri') !== assistant.returnTo) {
    return { ok: false, error: 'unknown-app' };
  }
  const state = single(fields, 'state');
  const refused = (error: string) =>
    ({
      ok: false,
      error: 'refused',
      to: assistantAnswer({ assistant, state }, { error }, origin),
    }) as const;
  const others = ['response_type', 'code_challenge', 'code_challenge_method', 'resource', 'state'];
  if (!once(fields, others)) return refused('invalid_request');
  const kind = single(fields, 'response_type');
  if (kind === null) return refused('invalid_request');
  if (kind !== 'code') return refused('unsupported_response_type');
  const challenge = single(fields, 'code_challenge');
  const proven = single(fields, 'code_challenge_method') === 'S256';
  if (challenge === null || !challengeForm.test(challenge) || !proven) {
    return refused('invalid_request');
  }
  if (state !== null && lengthInAddress(state) > longestState) return refused('invalid_request');
  const resource = single(fields, 'resource');
  if (resource !== null && resource !== connectionResource(origin))
    return refused('invalid_target');
  return { ok: true, request: { assistant, challenge, state } };
}
