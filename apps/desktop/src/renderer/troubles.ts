import type { ListedSubscription } from "@sowuu/core/core";
import { INDEX, pathOf, visibleName } from "@sowuu/core/names";
import type { Client } from "@sowuu/core/ipc";
import { inactive, PROBLEMS, refusalsByReason, TROUBLES } from "@sowuu/core/messages";
import type { Trouble } from "@sowuu/core/reports";
import { count, fullDate, t } from "@sowuu/ui";
import { navigation } from "./navigation.svelte.ts";
import { inWindow, syncProblem, translateError } from "./wording.ts";

/** How much a message shows, by the value of the parameter that core adds. */
export const SHOWS = {
  title: "Title and deadline",
  all: "Title, deadline and text",
  nothing: "Deadline only",
};

/** How people name a source. */
export const nameOf = ({ title, values = [] }: { title: string; values?: string[] }): string =>
  [t(title), ...values].join(" · ");

/** Why it does not work. For a source, also until when its content is complete, as far as that is known. */
export const textOf = ({ kind, message, since, neverSucceeded, lastSeen }: Trouble): string =>
  [
    message ? translateError(message, t) : t(TROUBLES[kind]),
    ...(lastSeen ? [fullDate(lastSeen)] : []),
    ...(since
      ? [t("Last up to date: {time}", { time: fullDate(since) })]
      : neverSucceeded
        ? [t("Never up to date")]
        : []),
  ].join(" · ");

/** Why nothing new comes from a source, and that its content may be old unless somebody decided so. */
export const staleness = (trouble: Trouble): string =>
  [...(inactive(trouble.kind) ? [] : [t("May be old")]), textOf(trouble)].join(" · ");

const hasOffer = (trouble: Trouble | null | undefined) =>
  Boolean(trouble?.offer && Object.keys(trouble.offer).length > 0);

/** With what a source could go on, and why it does not. The user only has to approve it. */
export const offerOf = ({ enabled, collectors }: ListedSubscription) =>
  enabled
    ? collectors.find(({ leaving, trouble }) => !leaving && hasOffer(trouble))?.trouble
    : null;

/** Something that Sowuu cannot settle alone. */
export interface Unsettled {
  id: string;
  title: string;
  detail: string;
  /** The kind of content that it is about. */
  type?: string;
  /** Its files are saved as soon as it has a first page, which the person can write here. */
  folder?: string;
  action?: { label: string; run: () => void };
  /** A source that only waits for approval. */
  approves?: string;
  dismiss?: number;
}

/** More than this are one thing, or a folder that was copied here would hide everything else. */
const MOST = 3;
const lastPart = (path: string) => path.split("/").at(-1) as string;

export function troublesOf({
  conflicts,
  needs,
  notices,
  paused,
  policy,
  problems,
  root,
  spaces,
}: Awaited<ReturnType<Client["status"]>>): Unsettled[] {
  const show = (path: string) => ({
    label: t("Show"),
    run: () => void window.sowuu.openPath(path ? `${root}/${path}` : root),
  });
  const savable =
    paused || policy.mirror ? [] : problems.filter(({ message }) => message === PROBLEMS.noIndex);
  // Each of them has its own answer. When one is saved, the next takes its place.
  const folders = savable.slice(0, MOST);
  const others = problems.filter((problem) => !folders.includes(problem));
  const [first] = others;
  return [
    ...spaces.flatMap((space): Unsettled[] => {
      const error = syncProblem(space);
      if (!error) return [];
      const detail =
        error === "This device has no access"
          ? space.unsent > 0
            ? t("{n} waiting. Connect this device again to sync.", { n: count(space.unsent) })
            : t("Changes do not sync. Connect this device again.")
          : space.unsent > 0
            ? t("{n} waiting. Your changes stay safe on this device.", { n: count(space.unsent) })
            : t("Your changes stay safe on this device, but do not sync.");
      return [
        {
          id: `sync ${space.name}`,
          title: translateError(error, t),
          detail,
          action: {
            label: t("Show"),
            run: () => navigation.go({ name: "settings", section: "sync" }),
          },
        },
      ];
    }),
    ...needs.map(({ subject, id, title, values, device, ...trouble }): Unsettled => {
      const text = textOf(trouble);
      const section = subject === "extension" ? "general" : "automatic";
      return {
        id: `${subject} ${id} ${device}`,
        title: nameOf({ title, values }),
        detail: device === null ? text : t("On {device}: {text}", { device, text }),
        ...(hasOffer(trouble) && { approves: id }),
        // What is wrong with the process itself is repaired in a terminal. The text has the command.
        ...(subject !== "device" && {
          action: { label: t("Show"), run: () => navigation.go({ name: "settings", section }) },
        }),
      };
    }),
    ...conflicts.map(({ uri, type, title, files }) => {
      const list = Array.isArray(files) ? files : [];
      const isOneFile = list.length === 1 && list[0] !== INDEX;
      const detail =
        list.length > 1
          ? t("Two versions · {files}", {
              files:
                list.length <= 3
                  ? list.join(", ")
                  : t("{files} and {n} more", {
                      files: list.slice(0, 2).join(", "),
                      n: count(list.length - 2),
                    }),
            })
          : t("Two versions");
      return {
        id: uri,
        type,
        title: isOneFile ? `${title} · ${list[0]}` : title,
        detail,
        action: {
          label: t("Compare"),
          run: () => navigation.open(isOneFile ? `${pathOf(uri)}/${list[0]}` : uri),
        },
      };
    }),
    ...notices
      .filter((n) => n.kind === "delete-undone" && n.path)
      .map(({ id, path, title, message }): Unsettled => ({
        id: `notice ${id}`,
        title: title || visibleName(path!),
        detail: t(message),
        dismiss: id,
        action: { label: t("Show"), run: () => navigation.open(path!) },
      })),
    ...[...refusalsByReason(spaces)].map(([message, n]) => ({
      id: message,
      title:
        message === PROBLEMS.newer
          ? t("Update Sowuu on this device to receive {n} more.", { n: count(n) })
          : n === 1
            ? t("Refused changes to 1 item")
            : t("Refused changes to {n} items", { n: count(n) }),
      detail: message === PROBLEMS.newer ? "" : translateError(message, t),
    })),
    ...folders.map(({ path, message }) => ({
      id: path,
      title: lastPart(path),
      detail: t(inWindow(message)),
      folder: path,
      action: show(path),
    })),
    ...(others.length > MOST && first
      ? [
          {
            id: "problems",
            title: t("{n} files are not saved", { n: count(others.length) }),
            detail: t("For example {name}: {text}", {
              name: visibleName(first.path),
              text: t(inWindow(first.message)),
            }),
            action: show(""),
          },
        ]
      : others.map(({ path, message }) => ({
          id: path,
          title: visibleName(path),
          detail: t(inWindow(message)),
          action: show(path),
        }))),
  ];
}
