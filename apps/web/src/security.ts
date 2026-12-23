import type { Config } from '@sveltejs/kit/vite';

type CspDirectives = NonNullable<NonNullable<Config['csp']>['directives']>;

/**
 * The Content Security Policy of ADR-0017 §4. SvelteKit adds a nonce per request to `script-src`;
 * inline scripts never run, and the only inline style is the one Svelte needs.
 */
export const contentSecurityPolicy = {
  'default-src': ['self'],
  'script-src': ['self'],
  'object-src': ['none'],
  'base-uri': ['none'],
  'frame-ancestors': ['none'],
  'form-action': ['self'],
  // Data and blob URLs for the QR codes of invitations and device sign-in (ADR-0010 §4, §5).
  'img-src': ['self', 'data:', 'blob:'],
  'connect-src': ['self'],
  // SvelteKit's route announcer hides itself with this exact style attribute, and no other inline
  // style is allowed (ADR-0017 §4, clarification). A new hash needs a look at what changed.
  'style-src-attr': ['unsafe-hashes', 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='],
} satisfies CspDirectives;

/**
 * Powerful browser features the app doesn't use, switched off. The camera stays on for this site
 * (QR scanning), and passkeys and Web Share keep their same-site default (ADR-0017 §4,
 * clarification).
 */
const unusedFeatures = [
  'accelerometer',
  'ambient-light-sensor',
  'autoplay',
  'bluetooth',
  'browsing-topics',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'geolocation',
  'gyroscope',
  'hid',
  'idle-detection',
  'local-fonts',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'picture-in-picture',
  'screen-wake-lock',
  'serial',
  'usb',
  'xr-spatial-tracking',
];

/** The policy as its header says it: everything in it but a scheme, such as `data:`, is quoted. */
const policyText = Object.entries(contentSecurityPolicy)
  .map(([directive, sources]) => {
    const quoted = sources.map((source) => (source.endsWith(':') ? source : `'${source}'`));
    return [directive, ...quoted].join(' ');
  })
  .join('; ');

/** The response headers of ADR-0017 §4, on every response. */
export const securityHeaders: Record<string, string> = {
  // SvelteKit replaces it on the pages it draws, with the same policy and the request's nonce.
  'content-security-policy': policyText,
  // The browser keeps no copy of a page, so going back after signing out asks for it again. The
  // sign-in page needs it too: signing in with JavaScript stays in its document.
  'cache-control': 'private, no-store',
  'strict-transport-security': 'max-age=63072000',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': ['camera=(self)', ...unusedFeatures.map((name) => `${name}=()`)].join(', '),
};
