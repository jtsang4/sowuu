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
    filters: ["date"],
    actions: {
      stopChecking: {
        title: "Stop checking",
        description: "Stop automatic checks; the saved copy and its versions stay",
        when: { checking: [""] },
        run() {
          return {
            set: { checking: "Off" },
            message: "Stopped automatic checks. Saved versions stay.",
          };
        },
      },
      resumeChecking: {
        title: "Resume checking",
        description: "Check this page again while it is in use",
        when: { checking: ["Off"] },
        run() {
          return {
            set: { checking: "" },
            message: "Automatic checks resumed.",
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
