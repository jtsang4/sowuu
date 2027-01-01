/**
 * Types and device-independent actions for saved copies and offers to keep repeated links.
 * Runs on every device (no Node.js imports).
 */
import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "kept",
    title: "Saved copy",
    plural: "Saved copies",
    description: "Readable copies of links you named, with versions and changed passages.",
    filters: ["date", "service", "status", "watching"],
    actions: {
      markSeen: {
        title: "Mark seen",
        description: "Clear the change notice on this page",
        when: { status: ["changed"] },
        run() {
          return {
            set: { status: "ok" },
            message: "Marked as seen.",
          };
        },
      },
      pin: {
        title: "Keep watching",
        description: "Keep checking this page even if you do not mention it for a month",
        when: { watching: ["active", "cooling"] },
        run() {
          return {
            set: { watching: "pinned" },
            message: "Will keep watching this page.",
          };
        },
      },
      stopWatching: {
        title: "Stop watching",
        description: "Stop automatic checks; the saved copy and its versions stay",
        when: { watching: ["active", "cooling", "pinned"] },
        run() {
          return {
            set: { watching: "stopped" },
            message: "Stopped automatic checks. Saved versions stay.",
          };
        },
      },
      resumeWatching: {
        title: "Watch again",
        description: "Check this page again while it is in use",
        when: { watching: ["stopped"] },
        run() {
          return {
            set: { watching: "active" },
            message: "Watching resumed.",
          };
        },
      },
    },
  });

  ctx.type({
    id: "kept/offers",
    title: "Offer to keep",
    plural: "Offers to keep",
    description: "Links you named in more than one conversation.",
    overview: { status: ["open"] },
    actions: {
      decline: {
        title: "No, do not ask for this service",
        description: "Remember not to offer keeping links from this service again",
        when: { status: ["open"] },
        run() {
          return {
            set: { status: "declined", declinedAt: new Date().toISOString() },
            message: "Will not ask about this service again.",
          };
        },
      },
    },
  });
});
