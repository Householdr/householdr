import type { Named } from '#lib/member-names.js';
import type { RuleAgainst } from '@householdr/application';

/** What the last form sent about a task came to, as the plan's action answers. */
export interface ItemOutcome {
  occurrence?: string;
  /** The assignment moved, as a task carried over has one in each week's plan. */
  assignment?: string;
  completed?: boolean;
  /** The completion to ask the reader about, who just did it (ADR-0003 §3b). */
  ask?: string;
  answeredFeedback?: boolean;
  /** Whether it was marked done without a connection, to be sent later. */
  waiting?: boolean;
  undone?: boolean;
  moved?: boolean;
  /** Whether it was taken away from everyone instead. */
  unassigned?: boolean;
  proposed?: boolean;
  answered?: 'accepted' | 'declined' | 'withdrawn';
  swapProblem?: string;
  /** The swap `swapProblem` is about. */
  swap?: string;
  problem?: string;
  /** Which rule of the task is against giving it to `member`. */
  rule?: RuleAgainst;
  member?: string;
  /** Whom the task's rules keep a pick-up from. */
  members?: string[];
  /** The assignment asked for in return. */
  take?: string;
  doers?: Named[];
}
