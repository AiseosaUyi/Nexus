import { describe, expect, it } from 'vitest';
import { nextFrom } from './series';

describe('nextFrom', () => {
  it('starts today for a series that already started and has never run', () => {
    expect(nextFrom({ starts_on: '2026-12-01', last_generated_through: null }, '2026-12-14')).toBe('2026-12-14');
  });
  it('waits for a future start date', () => {
    expect(nextFrom({ starts_on: '2027-02-01', last_generated_through: null }, '2026-12-14')).toBe('2027-02-01');
  });
  it('picks up the day after the last generated date', () => {
    expect(nextFrom({ starts_on: '2026-12-01', last_generated_through: '2027-02-07' }, '2026-12-14')).toBe('2027-02-08');
  });
  it('never goes back before today, even if the cron missed days', () => {
    expect(nextFrom({ starts_on: '2026-10-01', last_generated_through: '2026-11-30' }, '2026-12-14')).toBe('2026-12-14');
  });
});
