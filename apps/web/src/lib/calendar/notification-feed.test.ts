import { describe, expect, it } from 'vitest';
import { badgeText, bellAriaLabel, notificationHref, notificationLabel, relativeTime } from './notification-feed';

describe('notificationLabel', () => {
  it('prefixes the post title by kind', () => {
    expect(notificationLabel('review_requested', 'Launch post')).toBe('Needs your approval: Launch post');
    expect(notificationLabel('changes_requested', 'Launch post')).toBe('Changes requested: Launch post');
    expect(notificationLabel('client_review', 'X')).toBe('Client feedback: X');
  });

  it('falls back to Untitled for a missing title', () => {
    expect(notificationLabel('assigned', null)).toBe('Assigned to you: Untitled');
    expect(notificationLabel('overdue', '   ')).toBe('Overdue: Untitled');
  });

  it('describes a reschedule digest with no post', () => {
    expect(notificationLabel('schedule_changed', null)).toBe('Posts were rescheduled');
    expect(notificationLabel('schedule_changed', 'A')).toBe('Rescheduled: A');
  });

  it('handles an unknown kind', () => {
    expect(notificationLabel('mystery', 'A')).toBe('Update: A');
  });
});

describe('notificationHref', () => {
  it('opens the calendar on the post day when dated', () => {
    expect(notificationHref('acme', { publishDate: '2026-12-20', nodeId: 'n1' })).toBe('/w/acme/calendar?date=2026-12-20');
  });
  it('opens the post when undated', () => {
    expect(notificationHref('acme', { publishDate: null, nodeId: 'n1' })).toBe('/w/acme/n/n1');
  });
  it('ignores a malformed date', () => {
    expect(notificationHref('acme', { publishDate: 'x&y', nodeId: 'n1' })).toBe('/w/acme/n/n1');
  });
  it('falls back to the calendar', () => {
    expect(notificationHref('acme', { publishDate: null, nodeId: null })).toBe('/w/acme/calendar');
  });
});

describe('badge and aria label', () => {
  it('hides the badge at zero and caps at 99+', () => {
    expect(badgeText(0)).toBeNull();
    expect(badgeText(4)).toBe('4');
    expect(badgeText(150)).toBe('99+');
  });
  it('includes the unread count in the label', () => {
    expect(bellAriaLabel(0)).toBe('Notifications');
    expect(bellAriaLabel(3)).toBe('Notifications, 3 unread');
    expect(bellAriaLabel(120)).toBe('Notifications, 99+ unread');
  });
});

describe('relativeTime', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  it('formats recent times', () => {
    expect(relativeTime('2026-12-14T11:59:40Z', now)).toBe('Just now');
    expect(relativeTime('2026-12-14T11:55:00Z', now)).toBe('5m');
    expect(relativeTime('2026-12-14T09:00:00Z', now)).toBe('3h');
    expect(relativeTime('2026-12-12T12:00:00Z', now)).toBe('2d');
  });
  it('falls back to a date after a week', () => {
    expect(relativeTime('2026-11-30T12:00:00Z', now)).toBe('Nov 30');
  });
  it('returns empty for a bad date', () => {
    expect(relativeTime('nope', now)).toBe('');
  });
});
