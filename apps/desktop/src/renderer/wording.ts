import { PROBLEMS } from "@sowuu/core/messages";

const misplaced =
  "Not saved yet. Files belong in a folder such as personal/note/archive, with only lowercase letters, digits and hyphens in its name.";

/** The core tells agents which file to write. In the window, the person only wants to keep a folder. */
const IN_WINDOW: Record<string, string> = {
  [PROBLEMS.nonempty]:
    "This folder already has files in it. Choose a new one here. You can bring this folder in afterwards.",
  [PROBLEMS.noIndex]: "This folder is not saved yet.",
  [PROBLEMS.loose]: misplaced,
  [PROBLEMS.address]: misplaced,
  [PROBLEMS.hasIndex]: "This folder is already saved, or is part of one that is.",
};

/** A message of the core as the window says it, before it is translated. */
export const inWindow = (message: string): string => IN_WINDOW[message] ?? message;
