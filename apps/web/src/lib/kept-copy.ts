// What a browser keeps of someone's own tasks, for when it has no connection (ADR-0050 §2). The page
// that shows it is a file of its own, `static/not-connected.js`, which reads the same.

/** What the pages tell this browser about it. */
export interface TasksHere {
  /** Whoever is signed in, by the account's id; null for nobody. */
  account: string | null;
  /** Whether this browser keeps their tasks. */
  keeps: boolean;
}

/** One household's part: the reader's own tasks there, and nothing of anyone else. */
interface KeptPart {
  id: string;
  /** Its name, where they have more than one. */
  name: string | null;
  /** For how long after the copy was made its week goes on, in milliseconds. */
  lasts: number;
  /** The order of its `tasks` from each day on, which begins `from` milliseconds after the copy. */
  days: { from: number; order: number[] }[];
  tasks: {
    id: string;
    name: string;
    when: string;
    /** What it says once they did it; null while it is open. */
    done: string | null;
  }[];
}

/** The copy as the server makes it, in words. */
export interface KeptCopy {
  /** For how long after it was made it is shown, in milliseconds. */
  lasts: number;
  language: string;
  words: Record<'title' | 'hint' | 'none' | 'notSent' | 'notKept', string>;
  households: KeptPart[];
}

/**
 * The form of what is stored: another number for each change to it, so that what another release
 * stored counts as nothing.
 */
export const keptForm = 1;

/** Where it is stored in the browser's `localStorage`. */
export const keptKeys = { copy: 'householdr.tasks', ticked: 'householdr.ticked' } as const;

/** The copy as it is stored; without one yet, only whose it will be. */
export interface StoredCopy {
  form: typeof keptForm;
  account: string;
  /** When it was made, by this device's own clock, in epoch milliseconds. */
  at: number;
  copy: KeptCopy | null;
}

/** A task that was ticked and isn't sent yet: ids only, and when its week is over (ADR-0050 §5). */
export interface Ticked {
  household: string;
  occurrence: string;
  /** By this device's own clock, in epoch milliseconds. */
  ends: number;
}

export interface StoredTicked {
  form: typeof keptForm;
  account: string;
  ticked: Ticked[];
}

/** What keeps a tick of the open plan, once this browser keeps tasks (`kept-tasks.ts`). */
export interface TickKeeper {
  /**
   * Keeps that the reader ticked `occurrence` on the open plan, which sends it itself for as long as
   * it is open. Returns false when it can't be: only a task of their own that is in the copy.
   */
  hold: (household: string, occurrence: string) => boolean;
  /** Forgets the tick: it was sent, or taken back. */
  drop: (occurrence: string) => void;
  /** The plan was closed, so what is left is sent like any other. */
  release: () => void;
}

/** Set once this browser keeps tasks. */
export const tickKeeper: { current?: TickKeeper } = {};
