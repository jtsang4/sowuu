import type { Values } from "@sowuu/sdk";
import zh from "../zh.json" with { type: "json" };

/**
 * Why a routine waits. The app translates these texts as a whole, so they contain no names or numbers. The row of the
 * source says which routine it is.
 */
export const REASONS = {
  missing: "The wish is missing or has two versions. Restore it, or settle the conflict first",
  collected: "The wish came in through a source. Choose a page that you wrote yourself",
  changed: "The words of the wish changed. Nothing starts until you approve them",
  unapproved: "Nothing starts until you approve the words of the wish",
  device: "Choose one device for this routine in Automatic",
  windows: "Routines do not work on Windows yet. Choose another device",
  limit: "The daily limit for all routines has to be a positive whole number",
  spentUntilTime:
    "It has started as often as it may in one day. What is new waits until the next time",
  spentUntilMidnight:
    "It has started as often as it may in one day. What is new waits until midnight",
  allSpentUntilTime:
    "The routines on this device have started as often as they may in one day. What is new waits until the next time",
  allSpentUntilMidnight:
    "The routines on this device have started as often as they may in one day. What is new waits until midnight",
  failedUntilTime: "It failed, and the last report says why. What is new waits until the next time",
  failedUntilMidnight: "It failed, and the last report says why. What is new waits until midnight",
} as const;

/** What it does, for the list of sources. Each start can cost something, so it says when there is one. */
export const SUMMARY = [
  "Starts an agent at {at} on {days}, if something has changed under {when}",
  "Starts an agent every day at {at}, if something has changed under {when}",
  "Starts an agent at {at} on {days}",
  "Starts an agent every day at {at}",
  "Starts an agent after changes under {when}",
] as const;

/** Why a run has no result. */
export const FAILURES = {
  interrupted: "The agent was interrupted",
  late: "The agent was not done after 20 minutes",
  form: "The agent did not return a report and questions",
} as const;

/** A report is in the language of the wish, whatever the app speaks. What a program said stays as it is. */
export const say = (text: string, chinese: boolean): string =>
  (chinese && (zh as Values)[text]?.toString()) || text;
