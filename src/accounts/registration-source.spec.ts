import { registrationSource } from './registration-source';

describe('registrationSource', () => {
  it('keeps a source as stored: trimmed and lower-cased', () => {
    expect(registrationSource('lozenets-reception')).toBe('lozenets-reception');
    expect(registrationSource('  Instagram ')).toBe('instagram');
    expect(registrationSource('a')).toBe('a');
    expect(registrationSource('x'.repeat(60))).toBe('x'.repeat(60));
  });

  it('drops anything that is not a source, so the registration still goes through', () => {
    for (const value of [
      undefined,
      null,
      42,
      '',
      '   ',
      '-poster',
      'poster-',
      'gym poster',
      'poster_1',
      'плакат',
      '<script>',
      'x'.repeat(61),
    ]) {
      expect(registrationSource(value)).toBeUndefined();
    }
  });
});
