import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepOpenPage, loadLost } from '#lib/keep-open-page.js';

// An open page that loads again without a connection stays as it is (ADR-0019 §7).

const open = new URL('https://app.example/households/a/plan?week=2');
const data = 'https://app.example/households/a/plan/__data.json?week=2&x-sveltekit-invalidated=101';
const lost = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));

/** What SvelteKit reads as: no part of the page has anything new. */
const nothingNew = (parts: number) => ({
  type: 'data',
  nodes: Array.from({ length: parts }, () => ({ type: 'skip' })),
});

const told = vi.fn();
beforeEach(() => {
  told.mockReset();
  const page = new EventTarget();
  page.addEventListener(loadLost, told);
  vi.stubGlobal('document', page);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loading the open page again', () => {
  it('answers at once that nothing is new without a connection, and tells the live updates', async () => {
    const send = vi.fn(lost);
    const answer = await keepOpenPage(send, () => open)(data);
    expect(answer.ok).toBe(true);
    expect(await answer.json()).toEqual(nothingNew(3));
    expect(send).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('does so too when the answer was cut short', async () => {
    const cut = new Response(
      new ReadableStream({
        start: (stream) => {
          stream.error(new TypeError());
        },
      }),
    );
    const answer = await keepOpenPage(vi.fn(lost).mockResolvedValue(cut), () => open)(data);
    expect(await answer.json()).toEqual(nothingNew(3));
    expect(told).toHaveBeenCalledTimes(1);
  });

  it.each([200, 404, 503])('gives an answer of the server as it is: %i', async (status) => {
    const send = vi.fn(lost).mockResolvedValue(new Response('its answer', { status }));
    const answer = await keepOpenPage(send, () => open)(data);
    expect(answer.status).toBe(status);
    expect(await answer.text()).toBe('its answer');
    expect(told).not.toHaveBeenCalled();
  });

  it.each([
    [
      'another page',
      'https://app.example/households/a/tasks/__data.json?x-sveltekit-invalidated=01',
    ],
    ['the page at another address', data.replace('week=2', 'week=3')],
    ['anything else', 'https://app.example/households/a/plan?/complete'],
  ])('leaves %s to fail', async (_, address) => {
    await expect(keepOpenPage(lost, () => open)(address)).rejects.toThrow('Failed to fetch');
    expect(told).not.toHaveBeenCalled();
  });

  it('leaves a page to fail that nothing would load later', async () => {
    await expect(keepOpenPage(lost, () => null)(data)).rejects.toThrow('Failed to fetch');
    expect(told).not.toHaveBeenCalled();
  });
});
