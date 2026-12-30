import type { ResolvedPathname } from '$app/types';

/** The pages signing in goes back to, by what the sign-in page's address calls them. */
const back = {
  invitation: '/invitation',
  'guardian-invitation': '/guardian-invitation',
  'approve-device': '/approve-device',
  allow: '/allow',
} as const;
type Named = keyof typeof back;
const isNamed = (next: string): next is Named => Object.hasOwn(back, next);

/**
 * The whole path of a page of a household or of the account, which signing in goes back to as well.
 * None of their links holds a secret, and with only these characters a path can't lead to another
 * site, whatever a browser makes of it.
 */
const ownPage =
  /^\/(?:households\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:\/[\da-z-]+)*|account(?:\/(?:calendar|delete|former-households|language))?|security|notification-settings)$/;
const isOwnPage = (path: string): path is ResolvedPathname => ownPage.test(path);

type Address = { searchParams: Pick<URLSearchParams, 'get'> };

/** The page `url` asks to go back to: only one of these, whatever the address says. */
const nextOf = (url: Address): Named | ResolvedPathname | null => {
  const next = url.searchParams.get('next');
  return next !== null && (isNamed(next) || isOwnPage(next)) ? next : null;
};

/**
 * Where signing in leads: back to the invitation it came from (ADR-0010 §5), to the device whose
 * link was opened (§4), to what an assistant asked (ADR-0053 §3), or to the page of a household or the
 * account they wanted (§2, clarification), or else to the account's households (ADR-0005 §1). Only
 * these, so no address can send anyone elsewhere.
 */
export const afterSignIn = (url: Address): ResolvedPathname => {
  const next = nextOf(url);
  if (next === null) return '/';
  return isNamed(next) ? back[next] : next;
};

/**
 * `step`, the address of another step of signing in or of its form, with the way back that `url` has.
 * Of a page reached through a link with a token it is the name only: the token stays in its cookie
 * (ADR-0017 §4).
 */
export const onTheWayBack = <Step extends string>(step: Step, url: Address) => {
  const next = nextOf(url);
  // Still the same step, whatever its address says after that.
  return (next ? `${step}${step.includes('?') ? '&' : '?'}next=${next}` : step) as Step;
};

/**
 * Where the page at `path` sends someone to confirm it's them for `confirm` first (ADR-0010 §6), with
 * the way back to it, as `onTheWayBack` passes on.
 */
export const confirmFirst = (confirm: string, path: string) =>
  onTheWayBack(`/security?confirm=${confirm}`, {
    searchParams: new URLSearchParams({ next: path }),
  });

/**
 * Where whoever asks for the page at `path` goes to sign in, with the way back to it. What the rest
 * of its address says, such as that something was just saved, isn't kept.
 */
export const signInFor = (path: string): '/sign-in' | `/sign-in?next=${string}` =>
  isOwnPage(path) ? `/sign-in?next=${path}` : '/sign-in';
