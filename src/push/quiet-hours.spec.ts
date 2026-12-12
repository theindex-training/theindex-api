import { inQuietHours, sofiaMinutes } from './quiet-hours';

// December: Sofia is UTC+2.
const at = (sofiaClock: string) =>
  new Date(`2026-12-08T${sofiaClock}:00+02:00`);
const night = { enabled: true, start: '22:00', end: '07:00' };

describe('quiet hours', () => {
  it('reads the gym clock in Sofia time', () => {
    expect(sofiaMinutes(new Date('2026-12-08T20:30:00Z'))).toBe(22 * 60 + 30);
    // Summer: UTC+3.
    expect(sofiaMinutes(new Date('2026-07-08T20:30:00Z'))).toBe(23 * 60 + 30);
  });

  it('covers a window across midnight, start included and end excluded', () => {
    expect(inQuietHours(at('21:59'), night)).toBe(false);
    expect(inQuietHours(at('22:00'), night)).toBe(true);
    expect(inQuietHours(at('03:00'), night)).toBe(true);
    expect(inQuietHours(at('06:59'), night)).toBe(true);
    expect(inQuietHours(at('07:00'), night)).toBe(false);
  });

  it('covers a window within one day', () => {
    const afternoon = { enabled: true, start: '13:00', end: '15:30' };
    expect(inQuietHours(at('12:59'), afternoon)).toBe(false);
    expect(inQuietHours(at('13:00'), afternoon)).toBe(true);
    expect(inQuietHours(at('15:29'), afternoon)).toBe(true);
    expect(inQuietHours(at('15:30'), afternoon)).toBe(false);
  });

  it('is never quiet when switched off or when start and end are the same', () => {
    expect(inQuietHours(at('23:00'), { ...night, enabled: false })).toBe(false);
    expect(
      inQuietHours(at('23:00'), {
        enabled: true,
        start: '23:00',
        end: '23:00',
      }),
    ).toBe(false);
  });
});
