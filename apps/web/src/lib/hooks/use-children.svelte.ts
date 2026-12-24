import type { GuardianRequest } from '@householdr/application';
import type { SubmitFunction } from '$app/forms';
import { dayText } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

const statuses = {
  'signed-out': m['security.signed-out'],
  'not-found': m['security.not-found'],
  'passkey-removed': m['security.passkey-removed'],
  'passkey-not-found': m['security.passkey-not-found'],
  'account-deleted': m['children.account-deleted'],
  'birth-date-changed': m['child-birth-date.changed'],
  'profile-deleted': m['guardian-requests.profile-deleted'],
  'profile-corrected': m['guardian-requests.profile-corrected'],
  'guardian-joined': m['guardian-invitation.accepted'],
  'guardian-left': m['stop-guarding.done'],
  'request-asked': m['guardian-requests.asked'],
  'request-waiting': m['guardian-requests.waiting'],
  'request-refused': m['guardian-requests.refused'],
  'request-withdrawn': m['guardian-requests.withdrawn'],
  'request-lapsed': m['guardian-requests.lapsed'],
  'request-gone': m['guardian-requests.gone'],
};

/** The guardian's page of their children's devices: what a change did, and where the focus goes. */
export function useChildren(done: () => keyof typeof statuses | undefined) {
  /** Whose device or passkey the last change was about, where scripts run. */
  let changed = $state<string>();
  const headings: Record<string, HTMLElement | undefined> = $state({});

  /**
   * The button that was pressed leaves with its device or passkey, so the focus goes to the child's
   * heading rather than to the top of the page.
   */
  const keepFocus =
    (child: string): SubmitFunction =>
    () =>
    async ({ update }) => {
      changed = child;
      // Also after a refusal: another guardian may have signed the device out just before.
      await update({ refreshAll: true });
      // Or the page's own, when that part is gone too, as after the last request.
      (headings[child] ?? headings['page'])?.focus();
    };

  return {
    headings,
    /** What a request asks, in words; never who asks (ADR-0018 §6). */
    asked: (
      {
        kind,
        child: name,
        birthDate,
        own,
      }: Pick<GuardianRequest, 'kind' | 'child' | 'birthDate' | 'own'>,
      locale: string,
    ) => {
      switch (kind) {
        case 'account.delete':
          return own
            ? m['guardian-requests.own-deletion']({ name })
            : m['guardian-requests.deletion']({ name });
        case 'account.birth-date': {
          const date = birthDate === null ? '' : dayText(birthDate, locale);
          return own
            ? m['guardian-requests.own-birth-date']({ name, date })
            : m['guardian-requests.birth-date']({ name, date });
        }
        case 'profile.delete':
          return own
            ? m['guardian-requests.own-profile-deletion']({ name })
            : m['guardian-requests.profile-deletion']({ name });
        case 'profile.correct':
          return own
            ? m['guardian-requests.own-correction']({ name })
            : m['guardian-requests.correction']({ name });
      }
    },
    /** Which profile a request is about, as a child can have one in each of two households. */
    where: ({ kind, household }: Pick<GuardianRequest, 'kind' | 'household'>) => {
      if (kind === 'account.delete' || kind === 'account.birth-date') return null;
      return household === null
        ? m['guardian-requests.in-another']()
        : m['guardian-requests.in']({ household });
    },
    /** What correcting a profile changes, in words. */
    corrections: (
      {
        child,
        name,
        birthDate,
        oldBirthDate,
        adult,
      }: Pick<GuardianRequest, 'child' | 'name' | 'birthDate' | 'oldBirthDate' | 'adult'>,
      locale: string,
    ) =>
      [
        name !== null && m['guardian-requests.new-name']({ name }),
        birthDate !== null &&
          oldBirthDate !== null &&
          m['guardian-requests.new-birth-date']({
            date: dayText(birthDate, locale),
            old: dayText(oldBirthDate, locale),
          }),
        birthDate !== null &&
          (adult
            ? m['guardian-requests.makes-adult']({ name: child })
            : m['guardian-requests.birth-date-counts']({ name: child })),
      ].filter((text) => text !== false),
    keepFocus,
    /** The status message of `child`'s part (UI-12), or without scripts the one above them all. */
    statusOf: (child?: string) => {
      const last = done();
      return last && changed === child ? statuses[last]() : '';
    },
  };
}
