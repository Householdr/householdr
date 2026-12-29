import { accountHouseholdList } from '@householdr/application';
import { authContext } from '#lib/server/auth.js';
import { openRoutes } from '#lib/server/open-routes.js';

/**
 * The reader's household, where the breadcrumb starts on a page of their own at `route` (ADR-0049 §2);
 * null with several or none. A page in a household starts there, and an open page has no breadcrumb.
 */
export async function trailFrom({ session }: App.Locals, route: string | null) {
  if (!session || route === null || route === '/' || openRoutes.has(route)) return null;
  if (route.startsWith('/households/[household]')) return null;
  const [only, ...others] = await accountHouseholdList(await authContext(), session.accountId);
  return only && others.length === 0 ? only.id : null;
}
