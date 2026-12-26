/** The pages signing in goes back to, by what the sign-in page's address calls them. */
const back = {
  invitation: '/invitation',
  'guardian-invitation': '/guardian-invitation',
  'approve-device': '/approve-device',
} as const;

/**
 * Where signing in leads: back to the invitation it came from (ADR-0010 §5), or to the device whose
 * link was opened (§4), or else to the account's households (ADR-0005 §1). Only these, so no address
 * can send anyone elsewhere.
 */
export const afterSignIn = (url: { searchParams: Pick<URLSearchParams, 'get'> }) => {
  const next = url.searchParams.get('next');
  return next !== null && Object.hasOwn(back, next) ? back[next as keyof typeof back] : '/';
};
