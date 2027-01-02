import { BUILT_IN, CANNOT_ACT, FROM_NPM, PROBLEMS } from "@sowuu/core/messages";

/** The core tells agents which file to write. In the window, the person only wants to keep a folder. */
const IN_WINDOW: Record<string, string> = {
  [PROBLEMS.nonempty]:
    "This folder already has files in it. Choose a new one here. You can bring this folder in afterwards.",
  [PROBLEMS.noIndex]: "This folder is not saved yet.",
  [PROBLEMS.loose]:
    "Put these files in a folder such as personal/Family/Mum, then choose Save this folder.",
  [PROBLEMS.hasIndex]: "This folder is already saved, or is part of one that is.",
};

/** Network errors and transient proxy or rate-limit statuses where the server is temporarily unreachable. */
const UNREACHABLE =
  /^(E[A-Z0-9_]+|UND_ERR_[A-Z0-9_]+|fetch failed\b|No server answers at this address\b|Could not reach the server$|The connection closed unexpectedly$|The server did not answer in time$|The connection went silent$|The operation was aborted\b|This operation was aborted\b)| answered (429|502|503|504)\. Try again shortly, or check the server\.$/;

/** Why sync failed when the server answered with an error or refused access, rather than being out of reach. */
export const syncProblem = ({
  state,
  error,
}: {
  state: string;
  error: string | null;
}): string | null => (state === "offline" && error && !UNREACHABLE.test(error) ? error : null);

/** A message of the core as the window says it, before it is translated. */
export const inWindow = (message: string): string => IN_WINDOW[message] ?? message;

type Translate = (text: string, values?: Record<string, string | number>) => string;

/** Translates a failure reason from the core, sync server, or an extension, including patterns. */
export function translateError(message: string, t: Translate): string {
  if (message.startsWith(BUILT_IN)) {
    // A command to turn it on is for the command line. Here, the switch is in the list.
    const lines = message.split("\n");
    const say = (start: string) =>
      lines.filter((l) => l.startsWith(start)).map((l) => t(start) + l.slice(start.length));
    return [...say(BUILT_IN), ...say(FROM_NPM)].join(" · ");
  }
  if (message.startsWith(CANNOT_ACT)) {
    return t("This device cannot do it: {reason}", {
      reason: translateError(message.slice(CANNOT_ACT.length), t),
    });
  }
  let match: RegExpExecArray | null;
  if ((match = /^(.+) answered (\d+)\. Try again shortly, or check the server\.$/.exec(message))) {
    return t("{server} answered {status}. Try again shortly, or check the server.", {
      server: match[1]!,
      status: match[2]!,
    });
  }
  if ((match = /^Watching failed: (.+)$/.exec(message))) {
    return t("Watching failed: {reason}", { reason: translateError(match[1]!, t) });
  }
  if ((match = /^The extension "(.+)" is not ready on this device: (.+)$/.exec(message))) {
    return t("The extension “{name}” is not ready on this device: {reason}", {
      name: t(match[1]!),
      reason: translateError(match[2]!, t),
    });
  }
  if ((match = /^The extension "(.+)" is not ready: (.+)$/.exec(message))) {
    return t("The extension “{name}” is not ready: {reason}", {
      name: t(match[1]!),
      reason: translateError(match[2]!, t),
    });
  }
  if ((match = /^"([^"]+)" is required$/.exec(message))) {
    return t("“{name}” is required", { name: match[1]! });
  }
  if ((match = /^Not a valid extension source: (.+)$/.exec(message))) {
    return t("Not a valid extension source: {source}", { source: match[1]! });
  }
  if ((match = /^"([^"]+)" is the name of an extension that comes with Sowuu$/.exec(message))) {
    return t("“{name}” is the name of an extension that comes with Sowuu", { name: match[1]! });
  }
  if ((match = /^"([^"]+)" is too similar to "([^"]+)", which is installed$/.exec(message))) {
    return t("“{name}” is too similar to “{other}”, which is installed", {
      name: match[1]!,
      other: match[2]!,
    });
  }
  if (
    (match =
      /^The extension "(.+)" is still starting after (\d+) seconds\. Try again shortly\.$/.exec(
        message,
      ))
  ) {
    return t(
      "The extension “{name}” is still starting after {seconds} seconds. Try again shortly.",
      {
        name: t(match[1]!),
        seconds: match[2]!,
      },
    );
  }
  if (
    (match = /^Extensions are still starting after (\d+) seconds\. Try again shortly\.$/.exec(
      message,
    ))
  ) {
    return t("Extensions are still starting after {seconds} seconds. Try again shortly.", {
      seconds: match[1]!,
    });
  }
  if ((match = /^No extension "([^"]+)"$/.exec(message))) {
    return t("No extension “{name}”", { name: match[1]! });
  }
  if ((match = /^(.+) is gone$/.exec(message))) {
    return t("{device} is gone", { device: match[1]! });
  }
  if ((match = /^(.+) are gone$/.exec(message))) {
    return t("{devices} are gone", { devices: match[1]! });
  }
  if (
    (match =
      /^Permission to run `([^`]+)` is not allowed on this device\. Ask an agent to allow it again\.$/.exec(
        message,
      ))
  ) {
    return t(
      "Permission to run `{program}` is not allowed on this device. Ask an agent to allow it again.",
      {
        program: match[1]!,
      },
    );
  }
  return t(inWindow(message));
}

const SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Readable name for a lowercase slug type such as `site-visit`. Capitals and other scripts stay as written. */
export const humanizeKind = (segment: string): string =>
  SLUG.test(segment)
    ? segment.charAt(0).toUpperCase() + segment.slice(1).replaceAll("-", " ")
    : segment;
