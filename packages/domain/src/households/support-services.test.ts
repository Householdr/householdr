import { describe, expect, it } from 'vitest';
import { supportServiceIn } from './support-services';

describe('supportServiceIn (ADR-0018 §8, clarification)', () => {
  it('names the service of the household’s country, with its number and website', () => {
    expect(supportServiceIn('BE')).toEqual({
      name: '1712',
      phone: '1712',
      website: 'https://www.1712.be',
    });
    expect(supportServiceIn('NL')?.name).toBe('Veilig Thuis');
    expect(supportServiceIn('FR')?.phone).toBe('3919');
  });

  it('names the one for the reader’s language where the country has one for each', () => {
    expect(supportServiceIn('BE', 'fr')).toEqual({
      name: 'Écoute violences conjugales',
      phone: '0800 30 030',
      website: 'https://www.ecouteviolencesconjugales.be',
    });
    for (const language of ['en', 'nl'] as const) {
      expect(supportServiceIn('BE', language)?.name).toBe('1712');
    }
    // A country with one service has it for every reader, and one without has none.
    expect(supportServiceIn('FR', 'fr')?.name).toBe('3919');
    expect(supportServiceIn('NL', 'fr')?.name).toBe('Veilig Thuis');
    expect(supportServiceIn('LU', 'fr')).toBeUndefined();
  });

  it('has none yet for a country without an entry, or for what isn’t a country', () => {
    expect(supportServiceIn('DE')).toBeUndefined();
    expect(supportServiceIn('be')).toBeUndefined();
    expect(supportServiceIn('toString')).toBeUndefined();
  });

  it('links to secure websites only', () => {
    for (const code of ['BE', 'FR', 'NL']) {
      expect(supportServiceIn(code)?.website).toMatch(/^https:\/\//);
      expect(supportServiceIn(code, 'fr')?.website).toMatch(/^https:\/\//);
    }
  });
});
