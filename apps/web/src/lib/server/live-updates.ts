import { stdoutLogger } from '@householdr/adapters';
import { hears, listenForChanges, type Change, type Member } from '@householdr/application';
import { sessionStands, type Session } from '@householdr/auth';
import { authContext } from './auth';
import { householdAccess } from './household-access';

// The open streams of this web instance, and the one connection that feeds them all (ADR-0019 §1–§3).

/** How often a stream gets a comment line, and whoever holds it is checked again, in milliseconds. */
const checkEvery = 25_000;

/** How many streams a session may have open here at once: one per page someone has in front of them. */
const mostPerSession = 10;

/** An open page's stream. */
interface Stream {
  household: string;
  session: string;
  /** Who holds it, as the last check found them. */
  member: Member;
  send: (text: string) => void;
  close: () => void;
}

const streams = new Set<Stream>();
let listener: ReturnType<typeof listenForChanges> | undefined;
let stopping = false;
const isStopping = () => stopping;

const closeAll = () => {
  for (const stream of streams) stream.close();
};

/** Passes a change on: its type, and whether it was the member's own, never whose it was. */
function pass({ household, type, by }: Change) {
  for (const stream of streams) {
    if (stream.household !== household || !hears(stream.member, type)) continue;
    stream.send(`event: ${type}\ndata: ${by === stream.member.id ? 'yours' : 'other'}\n\n`);
  }
}

/** Starts listening with the first stream, so an instance without any holds no connection for it. */
function listen() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (.env.example).');
  // An open stream would hold up a stopping server until its time-out (ADR-0008 §13).
  process.once('SIGTERM', () => {
    stopping = true;
    closeAll();
    void listener?.close();
  });
  return listenForChanges(url, {
    onChange: pass,
    // What was announced meanwhile is lost: the pages connect again, and load everything again (§3).
    onLost: (error) => {
      stdoutLogger().error('live-updates.connection-lost', {}, error);
      closeAll();
    },
  });
}

/**
 * Opens a stream of the changes in `household` for `member`, whom the guard let in with `session`.
 * With each comment line it checks again what the guard checked, and `isOn`, the kill switch; the
 * stream ends when any of it no longer holds. Refused, with why, when the session has too many open
 * or the server is stopping.
 */
export async function openStream({
  session,
  household,
  member,
  isOn,
}: {
  session: Session;
  household: string;
  member: Member;
  isOn: () => boolean;
}): Promise<{ ok: true; body: ReadableStream } | { ok: false; error: 'too-many' | 'stopping' }> {
  const context = await authContext();
  if (isStopping()) return { ok: false, error: 'stopping' };
  listener ??= listen();
  await listener.ready();
  if (isStopping()) return { ok: false, error: 'stopping' };
  if ([...streams].filter((stream) => stream.session === session.id).length >= mostPerSession) {
    return { ok: false, error: 'too-many' };
  }

  const stillIn = async () => {
    if (!isOn() || !(await sessionStands(context, session))) return null;
    const found = await householdAccess(context, session.accountId, household);
    return found === 'paused' ? null : found;
  };
  const encoder = new TextEncoder();
  let forget = () => {};
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      const send = (text: string) => {
        controller.enqueue(encoder.encode(text));
      };
      const stream: Stream = {
        household,
        session: session.id,
        member,
        send,
        close: () => {
          forget();
          controller.close();
        },
      };
      const check = async () => {
        const now = await stillIn().catch((error: unknown) => {
          stdoutLogger().error('live-updates.check-failed', {}, error);
          return null;
        });
        if (!streams.has(stream)) return;
        if (!now) {
          stream.close();
          return;
        }
        stream.member = now;
        send(':\n\n');
      };
      const timer = setInterval(() => void check(), checkEvery);
      forget = () => {
        clearInterval(timer);
        streams.delete(stream);
      };
      streams.add(stream);
      // How long the browser waits to connect again: spread, so they don't all come back at once.
      send(`retry: ${String(Math.round(1000 + Math.random() * 4000))}\n\n`);
    },
    cancel: () => {
      forget();
    },
  });
  return { ok: true, body };
}
