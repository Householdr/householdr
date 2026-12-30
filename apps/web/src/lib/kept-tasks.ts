import { refreshAll } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { limitWait } from '#lib/answer-limit.js';
import { m } from '#lib/paraglide/messages.js';
import {
  keptForm,
  keptKeys,
  tickKeeper,
  type KeptCopy,
  type StoredCopy,
  type StoredTicked,
  type TasksHere,
  type Ticked,
} from '#lib/kept-copy.js';

// Keeps someone's own tasks in this browser, and sends what they ticked without a connection (ADR-0050).
// It is loaded only where something is kept, after the page has shown, and is one for all pages.

/** How old a copy is before there is a new one, in milliseconds. */
const freshFor = 60_000;
/** How many are sent at once. */
const mostAtOnce = 200;

/** What is stored under `key`, if it is of this form; storage can be refused altogether. */
function read(key: string): unknown {
  try {
    const found = JSON.parse(localStorage.getItem(key) ?? 'null') as { form?: unknown } | null;
    return found?.form === keptForm ? found : null;
  } catch {
    return null;
  }
}

/** Stores `value`; false when the browser refuses, as when it is full. */
function write(key: string, value: StoredCopy | StoredTicked) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function remove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing is stored where storage is refused.
  }
}

const storedCopy = () => read(keptKeys.copy) as StoredCopy | null;
const storedTicked = () => read(keptKeys.ticked) as StoredTicked | null;

/** Stores what is still ticked, by `account`. */
function keepTicked(account: string, ticked: Ticked[]) {
  if (ticked.length > 0) {
    return write(keptKeys.ticked, { form: keptForm, account, ticked });
  }
  remove(keptKeys.ticked);
  return true;
}

let here: TasksHere | null = null;
let say: (said: string[]) => void = () => {};
/** Counts the removals of the copy, after which no answer on its way stores one. */
let removed = 0;
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;
/** What the open plan sends itself. */
const held = new Set<string>();

function removeCopy() {
  removed += 1;
  clearTimeout(timer);
  timer = undefined;
  remove(keptKeys.copy);
}

/** What waits to be sent, of whoever this page is of. */
const toSend = () => {
  const stored = storedTicked();
  if (!stored || stored.account !== here?.account) return [];
  return stored.ticked.filter(({ occurrence }) => !held.has(occurrence));
};

/** The server's answer; `refused` for any that isn't a new copy, and null for none (ADR-0050 §3). */
async function ask(account: string, ticked: Ticked[]) {
  const asking = new AbortController();
  const answered = limitWait(asking);
  try {
    const response = await fetch(resolve('/kept-tasks'), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: asking.signal,
      body: JSON.stringify({
        account,
        ticked: ticked.map(({ household, occurrence }) => ({ household, occurrence })),
      }),
    });
    // The guard sends whoever isn't signed in any more to the sign-in page.
    if (response.type === 'opaqueredirect') return 'refused';
    // What stands before the app, as while it restarts, answers with a page instead.
    const byApp = response.headers.get('content-type')?.includes('application/json');
    if (response.status >= 500 || !byApp) return null;
    if (!response.ok) return 'refused';
    return (await response.json()) as { said: string[]; copy: KeptCopy | null };
  } catch {
    return null;
  } finally {
    answered();
  }
}

/** Sends what was ticked, and stores the new copy that comes back. */
async function exchange() {
  clearTimeout(timer);
  timer = undefined;
  const account = here?.account;
  if (!account || busy || !navigator.onLine) return;
  busy = true;
  const before = removed;
  const at = Date.now();
  const sending = toSend().slice(0, mostAtOnce);
  const answer = await ask(account, sending);
  busy = false;
  // Nor is it for whoever signed in meanwhile.
  if (answer === null || here?.account !== account) return;
  if (answer === 'refused') {
    removeCopy();
    return;
  }
  const kept = storedTicked();
  if (kept?.account === account && sending.length > 0) {
    const gone = new Set(sending.map(({ occurrence }) => occurrence));
    keepTicked(
      account,
      kept.ticked.filter(({ occurrence }) => !gone.has(occurrence)),
    );
  }
  if (answer.said.length > 0) {
    say(answer.said);
    // Live updates load what they changed; without those, a page that shows it does so now.
    if (page.data.live && !page.data.flags['live-updates']) void refreshAll();
  }
  if (!answer.copy) removeCopy();
  // Not once it was removed meanwhile, here or on another page.
  else if (removed === before && storedCopy()?.account === account) {
    write(keptKeys.copy, { form: keptForm, account, at, copy: answer.copy });
  }
}

/** Has a new copy made now, or once the last one is a minute old. */
function refresh() {
  if (timer) return;
  const age = Date.now() - (storedCopy()?.at ?? 0);
  if (age >= 0 && age < freshFor) timer = setTimeout(() => void exchange(), freshFor - age);
  else void exchange();
}

tickKeeper.current = {
  hold: (household, occurrence) => {
    const stored = storedCopy();
    const part = stored?.copy?.households.find(({ id }) => id === household);
    if (!stored || !here?.keeps || stored.account !== here.account) return false;
    if (!part?.tasks.some(({ id }) => id === occurrence)) return false;
    const others = (storedTicked()?.ticked ?? []).filter((one) => one.occurrence !== occurrence);
    const ends = stored.at + part.lasts;
    if (!keepTicked(stored.account, [...others, { household, occurrence, ends }])) return false;
    held.add(occurrence);
    return true;
  },
  drop: (occurrence) => {
    held.delete(occurrence);
    const stored = storedTicked();
    if (!stored) return;
    keepTicked(
      stored.account,
      stored.ticked.filter((one) => one.occurrence !== occurrence),
    );
  },
  release: () => {
    held.clear();
  },
};

window.addEventListener('online', () => {
  if (toSend().length > 0) void exchange();
});
document.addEventListener('visibilitychange', () => {
  // The last chance before the app is closed.
  if (document.hidden && timer) void exchange();
});
// Another page removed it, as it signed out.
window.addEventListener('storage', ({ key, newValue }) => {
  if (key === null || (key === keptKeys.copy && newValue === null)) removed += 1;
});
const signsOut = ({ target }: Event) =>
  (target as HTMLElement).matches('form[action$="?/signOut"]');
// The question comes before it is sent. An open plan asks about its own.
window.addEventListener(
  'submit',
  (event) => {
    if (!signsOut(event) || toSend().length === 0 || confirm(m['kept.sign-out']())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },
  { capture: true },
);
// Signing out on this device removes everything at once, so also without a connection. This is the last
// to hear of it, so nobody was asked and stayed.
window.addEventListener('submit', (event) => {
  if (!signsOut(event)) return;
  here = null;
  removeCopy();
  remove(keptKeys.ticked);
});

/**
 * Follows what each page that opens or loads again says of whoever is signed in: removes what isn't
 * theirs or isn't wanted any more, sends what waits, and has a new copy made. `saying` gets what became
 * of what was sent.
 */
export function follow(now: TasksHere | null, saying: (said: string[]) => void) {
  here = now;
  say = saying;
  const copy = storedCopy();
  const ticked = storedTicked();
  if (!now?.keeps || copy?.account !== now.account) removeCopy();
  if (!now) {
    remove(keptKeys.ticked);
    return;
  }
  if (now.account === null) {
    // Ids only, which wait for the same account to sign in, as long as they can still count.
    if (ticked) {
      const left = ticked.ticked.filter(({ ends }) => ends > Date.now());
      keepTicked(ticked.account, left);
    }
    return;
  }
  if (ticked?.account !== now.account) remove(keptKeys.ticked);
  if (now.keeps && !storedCopy()) {
    write(keptKeys.copy, { form: keptForm, account: now.account, at: 0, copy: null });
  }
  if (toSend().length > 0) void exchange();
  else if (now.keeps) refresh();
}
