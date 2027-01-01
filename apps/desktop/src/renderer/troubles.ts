import { TROUBLES } from "@sowuu/core/messages";
import type { Trouble } from "@sowuu/core/reports";
import { fullDate, t } from "@sowuu/ui";

/** How people name a source. */
export const nameOf = ({ title, values }: { title: string; values: string[] }): string =>
  [t(title), ...values].join(" · ");

/** Why it does not work. For a source, also until when its content is complete, as far as that is known. */
export const textOf = ({ kind, message, since, lastSeen }: Trouble): string =>
  [
    t(message ?? TROUBLES[kind]),
    ...(lastSeen ? [fullDate(lastSeen)] : []),
    ...(since ? [t("Last up to date: {time}", { time: fullDate(since) })] : []),
  ].join(" · ");
