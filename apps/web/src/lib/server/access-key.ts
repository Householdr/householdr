import { accessKeyHolder, type KeyHolder } from '@householdr/auth';
import type { RequestEvent } from '@sveltejs/kit';
import { authContext } from './auth';

// What the API answers (ADR-0025 §1, §4).

/** An answer in JSON, which nothing in between may keep. */
export const answer = (status: number, body: object, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });

/** An error of the API, by its code. */
export const refusal = (status: number, error: string, headers?: Record<string, string>) =>
  answer(status, { error }, headers);

/**
 * Answers a request with an access key as `use` does for whose key it is (ADR-0025 §4). Without a key
 * that works it is refused, and nothing is there at all while the flag is off.
 */
export async function withAccessKey(
  { locals, request }: Pick<RequestEvent, 'locals' | 'request'>,
  use: (holder: KeyHolder) => Promise<Response>,
): Promise<Response> {
  if (!locals.flags['access-keys']) return refusal(404, 'not-found');
  const found = await accessKeyHolder(await authContext(), request.headers.get('authorization'));
  if (found.ok) return use({ accountId: found.accountId, mayMark: found.mayMark });
  if (found.error === 'limit') return refusal(429, 'too-many-requests');
  return refusal(401, 'unknown-key', { 'www-authenticate': 'Bearer' });
}
