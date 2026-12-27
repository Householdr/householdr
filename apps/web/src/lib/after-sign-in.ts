/** The pages signing in goes back to, by what the sign-in page's address calls them. */
const back = {
  invitation: '/invitation',
  'guardian-invitation': '/guardian-invitation',
  'approve-device': '/approve-device',
} as const;

type Address = { searchParams: Pick<URLSearchParams, 'get'> };

/** The page `url` asks to go back to, by its name: only one of these, whatever the address says. */
export const nextOf = (url: Address): keyof typeof back | null => {
  const next = url.searchParams.get('next');
  return next !== null && Object.hasOwn(back, next) ? (next as keyof typeof back) : null;
};

/**
 * Where signing in leads: back to the invitation it came from (ADR-0010 §5), or to the device whose
 * link was opened (§4), or else to the account's households (ADR-0005 §1). Only these, so no address
 * can send anyone elsewhere.
 */
export const afterSignIn = (url: Address) => {
  const next = nextOf(url);
  return next ? back[next] : '/';
};

/**
 * `step`, the address of another step of signing in or of its form, with the way back that `url` has.
 * It is the page's name only: what the page is about, such as an invitation's token, stays in its
 * cookie (ADR-0017 §4).
 */
export const onTheWayBack = (step: string, url: Address) => {
  const next = nextOf(url);
  return next ? `${step}${step.includes('?') ? '&' : '?'}next=${next}` : step;
};
