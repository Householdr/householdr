import { m } from '#lib/paraglide/messages.js';
import type { CorrectionReason } from '@householdr/application';

/** Why a head corrected a balance, in words (ADR-0002 §7, clarification). */
export const correctionReasonWords: Record<CorrectionReason, () => string> = {
  'not-logged': m['correct-balance.not-logged'],
  'logged-by-mistake': m['correct-balance.logged-by-mistake'],
  'wrong-points': m['correct-balance.wrong-points'],
  agreed: m['correct-balance.agreed'],
  'earlier-correction': m['correct-balance.earlier-correction'],
};
