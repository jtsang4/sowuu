import { getContext, setContext } from "svelte";

export interface Subject {
  /** Element ID whose text names the matter, row, or section. */
  readonly id: string;
  /** Plain title text when known, so controls do not repeat an identical label. */
  readonly text?: () => string | undefined;
}

export const SUBJECT = Symbol("sowuu:subject");

/** Associates controls inside a row, card, or section action with its heading or title. */
export function provideSubject(subject: Subject | undefined): void {
  setContext(SUBJECT, subject);
}

export function getSubject(): Subject | undefined {
  return getContext<Subject | undefined>(SUBJECT);
}
