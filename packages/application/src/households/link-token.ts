import { createHash, randomBytes } from 'node:crypto';
import * as v from 'valibot';

// The token of an invitation link (ADR-0010 §5), of a household's or a co-guardian's.

/** A new token: 32 random bytes in base64url, so 43 characters. */
export const newToken = () => randomBytes(32).toString('base64url');

/** The hash of a link's token, which is all the database keeps of it (SEC-7). */
export const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url');

/** A token from a link (CODE-12). */
export const linkToken = v.pipe(v.string(), v.regex(/^[\w-]{43}$/));

/** How long an invitation link works (ADR-0010 §5). */
export const linkLifetime = { hours: 7 * 24 } as const;
