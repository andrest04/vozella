/** Process names that read badly once `.exe` is gone. Product names are not translated. */
const KNOWN_APPS: Readonly<Record<string, string>> = {
  msedge: 'Edge',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  olk: 'Outlook',
  outlook: 'Outlook',
  'ms-teams': 'Teams',
  teams: 'Teams',
  code: 'VS Code',
  chatgpt: 'ChatGPT',
};

/** `chrome.exe` reads as Chrome. Null when there is no usable name: say "the app" instead. */
export function friendlyAppName(processName: string | null): string | null {
  if (processName === null) return null;
  const base = processName
    .trim()
    .replace(/\.exe$/i, '')
    .trim();
  if (base === '') return null;
  const known = KNOWN_APPS[base.toLowerCase()];
  if (known !== undefined) return known;
  return base.charAt(0).toUpperCase() + base.slice(1);
}
