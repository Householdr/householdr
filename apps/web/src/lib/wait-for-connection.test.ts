import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForConnection } from '#lib/wait-for-connection.js';

// An open page that loads again without a connection waits for one (ADR-0019 §7).

const open = new URL('https://app.example/households/a/plan?week=2');
const data = 'https://app.example/households/a/plan/__data.json?week=2&x-sveltekit-invalidated=111';
const lost = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));

let connection: EventTarget & { onLine: boolean };
beforeEach(() => {
  vi.useFakeTimers();
  connection = Object.assign(new EventTarget(), { onLine: true });
  vi.stubGlobal('navigator', connection);
  vi.stubGlobal('addEventListener', connection.addEventListener.bind(connection));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('loading the open page again', () => {
  it('waits until the browser says that there is a connection', async () => {
    connection.onLine = false;
    const send = vi.fn(lost);
    const answer = waitForConnection(send, () => open)(data);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValue(new Response('the plan'));
    connection.dispatchEvent(new Event('online'));
    expect(await (await answer).text()).toBe('the plan');
  });

  it('asks again by itself while the browser thinks there is one', async () => {
    const send = vi
      .fn(lost)
      .mockImplementationOnce(lost)
      .mockResolvedValue(new Response('the plan'));
    const answer = waitForConnection(send, () => open)(data);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await (await answer).text()).toBe('the plan');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('asks again when the answer was cut short', async () => {
    const cut = new Response(
      new ReadableStream({
        start: (stream) => {
          stream.error(new TypeError());
        },
      }),
    );
    const send = vi.fn(lost).mockResolvedValueOnce(cut).mockResolvedValue(new Response('the plan'));
    const answer = waitForConnection(send, () => open)(data);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await (await answer).text()).toBe('the plan');
  });

  it('gives every answer of the server as it is', async () => {
    const send = vi.fn(lost).mockResolvedValue(new Response('no', { status: 503 }));
    expect((await waitForConnection(send, () => open)(data)).status).toBe(503);
  });

  it('neither asks again nor fails once the reader went to another page', async () => {
    let shown = open;
    const send = vi.fn(lost);
    const ended = vi.fn();
    void waitForConnection(send, () => shown)(data).then(ended, ended);
    await vi.advanceTimersByTimeAsync(0);
    shown = new URL('https://app.example/households/a/tasks');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
  });

  it.each([
    [
      'another page',
      'https://app.example/households/a/tasks/__data.json?x-sveltekit-invalidated=01',
    ],
    ['the page at another address', data.replace('week=2', 'week=3')],
    ['anything else', 'https://app.example/households/a/plan?/complete'],
  ])('leaves %s to fail', async (_, address) => {
    const send = vi.fn(lost);
    await expect(waitForConnection(send, () => open)(address)).rejects.toThrow('Failed to fetch');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('knows the start page, whose address ends with a slash', async () => {
    const send = vi.fn(lost).mockImplementationOnce(lost).mockResolvedValue(new Response('it'));
    const start = () => new URL('https://app.example/');
    const answer = waitForConnection(send, start)('https://app.example/__data.json');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await (await answer).text()).toBe('it');
  });
});
