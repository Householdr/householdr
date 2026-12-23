/**
 * Why a head corrects a balance: one of these, never text of their own, which would attach a note to
 * a person (ADR-0002 §7, clarification, ADR-0012 §2).
 */
export const correctionReasons = [
  'not-logged',
  'logged-by-mistake',
  'wrong-points',
  'agreed',
  'earlier-correction',
] as const;

export type CorrectionReason = (typeof correctionReasons)[number];

/**
 * The most points one correction can change a balance by, up or down, about 8 hours of work, so a
 * typing error can't upset the plans (ADR-0002 §7, clarification).
 */
export const maxCorrection = 500;
