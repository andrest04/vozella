import { describe, expect, it } from 'vitest';
import { friendlyAppName } from './app-name';

describe('friendlyAppName', () => {
  it('drops the .exe and capitalises the first letter', () => {
    expect(friendlyAppName('chrome.exe')).toBe('Chrome');
    expect(friendlyAppName('notepad.EXE')).toBe('Notepad');
    expect(friendlyAppName('Slack.exe')).toBe('Slack');
  });

  it('names the common apps whose process name reads badly', () => {
    expect(friendlyAppName('msedge.exe')).toBe('Edge');
    expect(friendlyAppName('WINWORD.EXE')).toBe('Word');
    expect(friendlyAppName('ms-teams.exe')).toBe('Teams');
  });

  it('gives null for a missing or blank name, so the caller says "the app"', () => {
    expect(friendlyAppName(null)).toBeNull();
    expect(friendlyAppName('  ')).toBeNull();
    expect(friendlyAppName('.exe')).toBeNull();
  });
});
