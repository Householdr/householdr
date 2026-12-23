import { m } from '#lib/paraglide/messages.js';

/** A device by its browser and operating system, as far as they are known (ADR-0012 §2). */
export const deviceName = ({
  browser,
  system,
}: {
  browser: string | null;
  system: string | null;
}) =>
  browser || system
    ? m['security.device']({
        browser: browser ?? m['security.unknown-browser'](),
        system: system ?? m['security.unknown-system'](),
      })
    : m['security.unknown-device']();
