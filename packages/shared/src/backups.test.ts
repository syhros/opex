import { describe, expect, it } from 'vitest';
import { backupKindOf, isBackupName, lastSlot, nextSlot } from './backups';

describe('backup schedule', () => {
  // Tuesday 1 December 2026, 10:00 local time.
  const now = new Date(2026, 11, 1, 10, 0, 0);

  it('daily: today at the time once it has passed, else yesterday', () => {
    expect(lastSlot(now, 'daily', '03:30')).toEqual(new Date(2026, 11, 1, 3, 30));
    expect(lastSlot(now, 'daily', '23:00')).toEqual(new Date(2026, 10, 30, 23, 0));
    expect(nextSlot(now, 'daily', '03:30')).toEqual(new Date(2026, 11, 2, 3, 30));
  });

  it('weekly: the last chosen weekday at the time', () => {
    expect(lastSlot(now, 'weekly', '03:30', 0)).toEqual(new Date(2026, 10, 29, 3, 30)); // Sunday
    expect(lastSlot(now, 'weekly', '03:30', 2)).toEqual(new Date(2026, 11, 1, 3, 30)); // today
    expect(lastSlot(now, 'weekly', '12:00', 2)).toEqual(new Date(2026, 10, 24, 12, 0)); // later today: last week
    expect(nextSlot(now, 'weekly', '03:30', 0)).toEqual(new Date(2026, 11, 6, 3, 30));
  });

  it('off: never', () => {
    expect(lastSlot(now, 'off', '03:30')).toBeNull();
    expect(nextSlot(now, 'off', '03:30')).toBeNull();
  });

  it('names: only opex backups, and their kind', () => {
    expect(isBackupName('opex-backup-20261201-033000-scheduled.tar')).toBe(true);
    expect(isBackupName('../opex.db')).toBe(false);
    expect(isBackupName('opex-backup-x/../../a.tar')).toBe(false);
    expect(backupKindOf('opex-backup-20261201-033000-scheduled.tar')).toBe('scheduled');
    expect(backupKindOf('opex-backup-20261201-033000-before-restore.tar')).toBe('before-restore');
    expect(backupKindOf('opex-backup-20261201-033000.tar')).toBe('manual');
  });
});
