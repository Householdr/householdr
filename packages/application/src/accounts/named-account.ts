import { accounts } from '@householdr/db';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';

/** How the operator names an account: by its id or by its e-mail address, one of the two (CODE-12). */
export const accountNamed = v.union([
  v.object({ account: v.pipe(v.string(), v.uuid()), email: v.optional(v.undefined()) }),
  v.object({
    email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email()),
    account: v.optional(v.undefined()),
  }),
]);

/** The condition that finds the account so named. */
export const isAccountNamed = (named: v.InferOutput<typeof accountNamed>) =>
  named.account === undefined ? eq(accounts.email, named.email) : eq(accounts.id, named.account);
