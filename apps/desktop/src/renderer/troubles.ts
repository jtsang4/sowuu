import type { Client } from "@sowuu/core/ipc";
import { inactive, refusalsByReason, TROUBLES } from "@sowuu/core/messages";
import type { Trouble } from "@sowuu/core/reports";
import { count, fullDate, t } from "@sowuu/ui";
import { navigation } from "./navigation.svelte.ts";

/** How people name a source. */
export const nameOf = ({ title, values = [] }: { title: string; values?: string[] }): string =>
  [t(title), ...values].join(" · ");

/** Why it does not work. For a source, also until when its content is complete, as far as that is known. */
export const textOf = ({ kind, message, since, lastSeen }: Trouble): string =>
  [
    t(message ?? TROUBLES[kind]),
    ...(lastSeen ? [fullDate(lastSeen)] : []),
    ...(since ? [t("Last up to date: {time}", { time: fullDate(since) })] : []),
  ].join(" · ");

/** Why nothing new comes from a source, and that its content may be old unless somebody decided so. */
export const staleness = (trouble: Trouble): string =>
  [...(inactive(trouble.kind) ? [] : [t("May be old")]), textOf(trouble)].join(" · ");

/** Something that Sowuu cannot settle alone. */
export interface Unsettled {
  id: string;
  title: string;
  detail: string;
  /** The kind of content that it is about. */
  type?: string;
  action?: { label: string; run: () => void };
}

/** More than this are one thing, or a folder that was copied here would hide everything else. */
const MOST = 3;
const lastPart = (path: string) => path.split("/").at(-1) as string;

export function troublesOf({
  conflicts,
  needs,
  problems,
  root,
  spaces,
}: Awaited<ReturnType<Client["status"]>>): Unsettled[] {
  const show = (path: string) => ({
    label: t("Show"),
    run: () => void window.sowuu.openPath(path ? `${root}/${path}` : root),
  });
  const [first] = problems;
  return [
    ...needs.map(({ subject, id, title, values, device, ...trouble }): Unsettled => {
      const text = textOf(trouble);
      const section = subject === "extension" ? "extensions" : "sources";
      return {
        id: `${subject} ${id} ${device}`,
        title: nameOf({ title, values }),
        detail: device === null ? text : t("On {device}: {text}", { device, text }),
        // What is wrong with the process itself is repaired in a terminal. The text has the command.
        ...(subject !== "device" && {
          action: { label: t("Show"), run: () => navigation.go({ name: "settings", section }) },
        }),
      };
    }),
    ...conflicts.map(({ uri, type, title }) => ({
      id: uri,
      type,
      title,
      detail: t("Two versions"),
      action: { label: t("Compare"), run: () => navigation.open(uri) },
    })),
    ...[...refusalsByReason(spaces)].map(([message, n]) => ({
      id: message,
      title:
        n === 1
          ? t("Refused changes to 1 resource")
          : t("Refused changes to {n} resources", { n: count(n) }),
      detail: t(message),
    })),
    ...(problems.length > MOST && first
      ? [
          {
            id: "problems",
            title: t("{n} files are not saved", { n: count(problems.length) }),
            detail: t("For example {name}: {text}", {
              name: lastPart(first.path),
              text: t(first.message),
            }),
            action: show(""),
          },
        ]
      : problems.map(({ path, message }) => ({
          id: path,
          title: lastPart(path),
          detail: t(message),
          action: show(path),
        }))),
  ];
}
