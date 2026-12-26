/** Text that is not saved yet. It survives leaving the page and closing the app. */
export interface Draft {
  /** The revision it was written on. */
  base: string;
  text: string;
}

const key = (uri: string) => `draft:${uri}`;

export function draftOf(uri: string): Draft | null {
  const stored = localStorage.getItem(key(uri));
  return stored === null ? null : (JSON.parse(stored) as Draft);
}

export function keepDraft(uri: string, draft: Draft | null): void {
  if (draft) localStorage.setItem(key(uri), JSON.stringify(draft));
  else localStorage.removeItem(key(uri));
}
