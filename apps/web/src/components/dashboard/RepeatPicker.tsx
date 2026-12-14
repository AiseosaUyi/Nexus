'use client';

// "Repeat" row for the create panel: Does not repeat / Weekly on [days] /
// Every 2 weeks / Monthly on day N, and an optional end date. Controlled:
// value null means "does not repeat".

import { Repeat } from 'lucide-react';
import { cn } from '@/lib/utils';
import { describeRule, isDateStr, weekdayOf, type RecurrenceRule } from '@/lib/calendar/recurrence';

export type RepeatValue = { rule: RecurrenceRule; endsOn: string | null } | null;

type Mode = 'none' | 'weekly' | 'biweekly' | 'monthly';

interface RepeatPickerProps {
  value: RepeatValue;
  onChange: (value: RepeatValue) => void;
  /** The post's date; repeats start here. Empty means it can't repeat yet. */
  startsOn: string;
  disabled?: boolean;
}

const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function modeOf(v: RepeatValue): Mode {
  if (!v) return 'none';
  if (v.rule.freq === 'monthly') return 'monthly';
  return v.rule.interval === 2 ? 'biweekly' : 'weekly';
}

const fieldClass =
  'bg-transparent border border-border rounded-lg px-2 py-1 text-[13px] text-foreground outline-none focus:border-cta/40 transition-colors cursor-pointer [color-scheme:dark]';

export default function RepeatPicker({ value, onChange, startsOn, disabled }: RepeatPickerProps) {
  const hasDate = isDateStr(startsOn);
  const mode = modeOf(value);
  const startDay = hasDate ? weekdayOf(startsOn) : 1;
  const startMonthDay = hasDate ? Number(startsOn.slice(8, 10)) : 1;

  const setMode = (m: Mode) => {
    const endsOn = value?.endsOn ?? null;
    if (m === 'none') return onChange(null);
    if (m === 'monthly') return onChange({ rule: { freq: 'monthly', interval: 1, monthDay: value?.rule.monthDay ?? startMonthDay }, endsOn });
    const weekdays = value?.rule.freq === 'weekly' && value.rule.weekdays?.length ? value.rule.weekdays : [startDay];
    onChange({ rule: { freq: 'weekly', interval: m === 'biweekly' ? 2 : 1, weekdays }, endsOn });
  };

  const toggleDay = (d: number) => {
    if (!value || value.rule.freq !== 'weekly') return;
    const cur = new Set(value.rule.weekdays ?? [startDay]);
    if (cur.has(d)) {
      if (cur.size === 1) return; // at least one day
      cur.delete(d);
    } else {
      cur.add(d);
    }
    onChange({ ...value, rule: { ...value.rule, weekdays: [...cur].sort((a, b) => a - b) } });
  };

  const setMonthDay = (n: number) => {
    if (!value || value.rule.freq !== 'monthly') return;
    const monthDay = Math.min(31, Math.max(1, Math.round(n) || 1));
    onChange({ ...value, rule: { ...value.rule, monthDay } });
  };

  const setEnd = (endsOn: string | null) => {
    if (!value) return;
    onChange({ ...value, endsOn });
  };

  const endBeforeStart = !!(value?.endsOn && hasDate && value.endsOn < startsOn);

  return (
    <div className="px-2 py-2 rounded-lg hover:bg-hover transition-colors">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 w-36 shrink-0">
          <Repeat className="w-4 h-4 text-muted" />
          <span className="text-[13px] text-muted">Repeat</span>
        </div>
        <select
          value={mode}
          disabled={disabled || !hasDate}
          onChange={(e) => setMode(e.target.value as Mode)}
          aria-label="Repeat"
          className={cn(fieldClass, 'disabled:opacity-50 disabled:cursor-not-allowed')}
        >
          <option value="none">Does not repeat</option>
          <option value="weekly">Weekly</option>
          <option value="biweekly">Every 2 weeks</option>
          <option value="monthly">Monthly</option>
        </select>
        {!hasDate && <span className="text-[12px] text-muted">Pick a date first</span>}
      </div>

      {value && (
        <div className="mt-2 sm:ml-[156px] space-y-2">
          {value.rule.freq === 'weekly' ? (
            <div className="flex items-center gap-1" role="group" aria-label="Days of the week">
              {DAY_LETTERS.map((letter, d) => {
                const on = (value.rule.weekdays ?? [startDay]).includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleDay(d)}
                    aria-pressed={on}
                    aria-label={DAY_NAMES[d]}
                    title={DAY_NAMES[d]}
                    className={cn(
                      'w-7 h-7 rounded-full text-[12px] font-medium transition-colors cursor-pointer',
                      on ? 'bg-cta text-cta-foreground' : 'border border-border text-foreground/60 hover:text-foreground hover:bg-hover'
                    )}
                  >
                    {letter}
                  </button>
                );
              })}
            </div>
          ) : (
            <label className="flex items-center gap-2 text-[13px] text-muted">
              On day
              <input
                type="number"
                min={1}
                max={31}
                disabled={disabled}
                value={value.rule.monthDay ?? startMonthDay}
                onChange={(e) => setMonthDay(Number(e.target.value))}
                className={cn(fieldClass, 'w-16')}
              />
              <span className="text-[12px]">of each month</span>
            </label>
          )}

          <div className="flex items-center gap-2 text-[13px] text-muted">
            Ends
            <select
              value={value.endsOn ? 'on' : 'never'}
              disabled={disabled}
              onChange={(e) => setEnd(e.target.value === 'never' ? null : value.endsOn ?? startsOn)}
              aria-label="Ends"
              className={fieldClass}
            >
              <option value="never">Never</option>
              <option value="on">On date</option>
            </select>
            {value.endsOn && (
              <input
                type="date"
                value={value.endsOn}
                min={startsOn}
                disabled={disabled}
                onChange={(e) => setEnd(e.target.value || null)}
                aria-label="End date"
                className={fieldClass}
              />
            )}
          </div>

          <p className={cn('text-[12px]', endBeforeStart ? 'text-red-500' : 'text-muted')}>
            {endBeforeStart
              ? 'The end date must be on or after the post date.'
              : `${describeRule(value.rule, value.endsOn)}. Posts are added 8 weeks ahead.`}
          </p>
        </div>
      )}
    </div>
  );
}
