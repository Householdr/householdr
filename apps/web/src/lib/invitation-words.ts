import { m } from '#lib/paraglide/messages.js';

/** What `InvitationLink` says about a link, by whom it is for. */
export interface InvitationWords {
  label: string;
  help: string;
  shareTitle: string;
  shareText: string;
  qrHelp: string;
  qr: string;
}

/** For the link that joins `household` as `name` (ADR-0010 §5). */
export const memberLink = ({
  name,
  household,
}: {
  name: string;
  household: string;
}): InvitationWords => ({
  label: m['household.link']({ name }),
  help: m['household.link-help']({ name }),
  shareTitle: m['household.share-title']({ household }),
  shareText: m['household.share-text']({ household }),
  qrHelp: m['household.qr-help']({ name }),
  qr: m['household.qr']({ name }),
});

/** For the link that makes someone a child's guardian, without the child's name (ADR-0010 §9). */
export const guardianLink = (): InvitationWords => ({
  label: m['co-guardians.link'](),
  help: m['co-guardians.link-help'](),
  shareTitle: m['co-guardians.share-title'](),
  shareText: m['co-guardians.share-text'](),
  qrHelp: m['co-guardians.qr-help'](),
  qr: m['co-guardians.qr'](),
});
