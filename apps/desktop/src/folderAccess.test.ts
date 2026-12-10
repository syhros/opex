import { describe, expect, it } from 'vitest';
import { inheritsFromParent, lockArgs, needsLocking, sidFromWhoami } from './folderAccess';

describe('locking opex Server folders to this Windows account', () => {
  const home = 'C:\\Users\\sam';

  it('locks local folders outside the profile, on Windows only', () => {
    expect(needsLocking('D:\\Media\\Server', home, 'win32')).toBe(true);
    expect(needsLocking('C:\\opex', home, 'win32')).toBe(true);
    expect(needsLocking('C:\\Users\\samantha\\opex', home, 'win32')).toBe(true);
    expect(needsLocking('C:\\Users\\Sam\\AppData\\Roaming\\opex Server', home, 'win32')).toBe(false);
    expect(needsLocking('\\\\nas\\media\\opex', home, 'win32')).toBe(false);
    expect(needsLocking('/var/lib/opex', '/home/sam', 'linux')).toBe(false);
  });

  it('reads the account SID and whether permissions are still inherited', () => {
    expect(sidFromWhoami('"desktop-1\\sam","S-1-5-21-1-2-3-1001"\r\n')).toBe('S-1-5-21-1-2-3-1001');
    expect(sidFromWhoami('')).toBeNull();
    expect(inheritsFromParent('D:\\Media\\Server NT AUTHORITY\\Authenticated Users:(I)(OI)(CI)(M)')).toBe(true);
    expect(inheritsFromParent('D:\\Media\\Server DESKTOP-1\\sam:(OI)(CI)(F)\n NT AUTHORITY\\SYSTEM:(OI)(CI)(F)')).toBe(false);
  });

  it('grants only this account, SYSTEM and Administrators, by SID', () => {
    expect(lockArgs('D:\\Media\\Server', 'S-1-5-21-9')).toEqual([
      'D:\\Media\\Server',
      '/inheritance:r',
      '/grant:r',
      '*S-1-5-21-9:(OI)(CI)F',
      '/grant:r',
      '*S-1-5-18:(OI)(CI)F',
      '/grant:r',
      '*S-1-5-32-544:(OI)(CI)F',
      '/q',
    ]);
  });
});
