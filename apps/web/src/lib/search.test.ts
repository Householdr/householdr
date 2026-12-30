import { describe, expect, it, vi } from 'vitest';
import { searchFor, searchLength } from './search';

describe('searching in texts on the page', () => {
  const texts = ['Crème brûlée maken', 'Voor zondag, met slagroom', 'Keuken'];

  it('doesn’t mind accents or capitals, in the search or in the text', () => {
    expect(searchFor('creme BRULEE')(texts)).toBe(true);
    expect(searchFor('Kéuken')(texts)).toBe(true);
    expect(searchFor("foto's")(['Foto’s sorteren'])).toBe(true);
  });

  it('finds part of a word, and every word wherever it is', () => {
    expect(searchFor('room')(texts)).toBe(true);
    expect(searchFor('  keuken   zondag ')(texts)).toBe(true);
    expect(searchFor('keuken maandag')(texts)).toBe(false);
  });

  it('finds everything while nothing is typed', () => {
    expect(searchFor('')(texts)).toBe(true);
    expect(searchFor('  ')(texts)).toBe(true);
  });

  it('reads no more of a search than its field takes', () => {
    const longest = `keuken${' '.repeat(searchLength - 'keuken'.length)}`;
    expect(searchFor(`${longest}maandag`)(texts)).toBe(true);
    expect(searchFor(`${longest.slice(1)}m`)(['euken'])).toBe(false);
  });

  it('works the search out once, however many tasks there are', () => {
    const worked = vi.spyOn(String.prototype, 'normalize');
    try {
      const isFound = searchFor('keuken');
      expect(['Keuken', 'Badkamer', 'Keukenkast'].filter((name) => isFound([name]))).toHaveLength(
        2,
      );
      expect(worked).toHaveBeenCalledTimes(4);
    } finally {
      worked.mockRestore();
    }
  });
});
