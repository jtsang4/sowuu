import { PROBLEMS } from "@sowuu/core/messages";

/** The core tells agents which file to write. In the window, the person only wants to keep a folder. */
const IN_WINDOW: Record<string, string> = {
  [PROBLEMS.nonempty]:
    "This folder already has files in it. Choose a new one here. You can bring this folder in afterwards.",
  [PROBLEMS.noIndex]: "This folder is not saved yet.",
  [PROBLEMS.loose]:
    "Put these files in a folder such as personal/Family/Mum, then choose Save this folder.",
  [PROBLEMS.hasIndex]: "This folder is already saved, or is part of one that is.",
};

/** A message of the core as the window says it, before it is translated. */
export const inWindow = (message: string): string => IN_WINDOW[message] ?? message;
