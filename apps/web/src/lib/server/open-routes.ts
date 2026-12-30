/** The routes anyone may open; every other one needs a session (ADR-0017 §2). */
export const openRoutes = new Set([
  '/sign-in',
  '/sign-in/passkey/options',
  '/sign-in/passkey',
  '/sign-in/two-factor',
  '/sign-in/device',
  '/sign-in/device/session',
  // A child resting on this device goes on from the sign-in page (ADR-0010 §7, clarification).
  '/change-child',
  // Where signing in to a suspended account leads; it says nothing of whose it is (ADR-0018 §8).
  '/suspended',
  // Choosing a language before signing in (ADR-0016 §2).
  '/language',
  // The link in a waiting device's QR code; the page it leads to needs a session (ADR-0010 §4).
  '/approve-device/[code]',
  '/forgot-password',
  '/recovery-code',
  '/reset-password',
  '/reset-password/passkey/options',
  '/reset-password/passkey',
  '/reset-password/[token]',
  '/sign-up',
  '/sign-up/[token]',
  '/sign-up/household',
  '/sign-up/household/passkey/options',
  '/sign-up/household/passkey',
  '/invitations/[token]',
  '/invitation',
  '/invitation/passkey/options',
  '/invitation/passkey',
  '/guardian-invitations/[token]',
  '/guardian-invitation',
  '/health',
  // An e-mail's one-click unsubscribe works without signing in (ADR-0014 §6, clarification).
  '/unsubscribe/[token]',
  '/unsubscribe',
  // Whoever reads the address of a child who takes an account over can stop it (ADR-0043 §2).
  '/stop-take-over/[token]',
  '/stop-take-over',
  // A calendar app can't sign in: the address is the key (ADR-0041).
  '/calendar/[token].ics',
  // Someone's own tools can't either: they send an access key (ADR-0025).
  '/api/v1/tasks',
  '/api/v1/tasks/[id]/done',
  // Nor can their AI assistant, which sends one too (ADR-0026 §2).
  '/mcp',
  // It finds there how to connect with "Allow", and its server gets the tokens (ADR-0053 §5).
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/oauth/token',
  // Someone signs in from there and comes back, with what the assistant asked in a cookie (§3).
  '/allow',
  // How to report a vulnerability, for anyone (ADR-0017 §11).
  '/.well-known/security.txt',
]);

/**
 * The open page at `path`, to come back to in another language (ADR-0016 §2): the sign-in page for
 * anything else, such as a link with a token, so an address never leads anywhere else.
 */
export const openPage = (path: string | null) =>
  path !== null && openRoutes.has(path) && !path.includes('[') ? path : '/sign-in';
