import { readTaskList } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import { textOf } from './file-text';

// The text of a file someone chose, in what Excel and others write it in (ADR-0042 §2, ADR-0051 §6).

const list = 'Taak;Duur\r\nCafé 🧹;1,5 uur\r\n';
const utf16 = (text: string, littleEndian: boolean) => {
  const bytes = new DataView(new ArrayBuffer(text.length * 2));
  for (let i = 0; i < text.length; i++) bytes.setUint16(i * 2, text.charCodeAt(i), littleEndian);
  return new Uint8Array(bytes.buffer);
};

describe('textOf', () => {
  it('reads UTF-8 and UTF-16, without the mark in front that says which', () => {
    expect(textOf(new TextEncoder().encode(list))).toBe(list);
    expect(textOf(new TextEncoder().encode(`\ufeff${list}`))).toBe(list);
    expect(textOf(utf16(`\ufeff${list}`, true))).toBe(list);
    expect(textOf(utf16(`\ufeff${list}`, false))).toBe(list);
  });

  it('reads what Windows wrote before', () => {
    // "Café – €5" in windows-1252, which is no UTF-8.
    const bytes = [0x43, 0x61, 0x66, 0xe9, 0x20, 0x96, 0x20, 0x80, 0x35];
    expect(textOf(new Uint8Array(bytes))).toBe('Café – €5');
  });

  it('gives a list that can be read, or is refused when it isn’t text', () => {
    expect(readTaskList(textOf(utf16(`\ufeff${list}`, true)))).toMatchObject({
      ok: true,
      tasks: [{ name: 'Café 🧹', minutes: { read: 90 } }],
    });
    // The start of a workbook, which is a zip file.
    const workbook = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
    expect(readTaskList(textOf(workbook))).toEqual({ ok: false, error: 'unreadable' });
  });
});
