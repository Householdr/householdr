import { describe, expect, it } from 'vitest';
import { matches } from './search';

describe('searching in texts on the page', () => {
  const texts = ['Crème brûlée maken', 'Voor zondag, met slagroom', 'Keuken'];

  it('doesn’t mind accents or capitals, in the search or in the text', () => {
    expect(matches('creme BRULEE', texts)).toBe(true);
    expect(matches('Kéuken', texts)).toBe(true);
    expect(matches("foto's", ['Foto’s sorteren'])).toBe(true);
  });

  it('finds part of a word, and every word wherever it is', () => {
    expect(matches('room', texts)).toBe(true);
    expect(matches('  keuken   zondag ', texts)).toBe(true);
    expect(matches('keuken maandag', texts)).toBe(false);
  });

  it('finds everything while nothing is typed', () => {
    expect(matches('', texts)).toBe(true);
    expect(matches('  ', texts)).toBe(true);
  });
});
