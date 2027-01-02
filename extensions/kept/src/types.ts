/** Kinds and actions that need nothing of a device, so they work on all of them. */
import { defineTypes } from "@sowuu/sdk";

export default defineTypes((ctx) => {
  ctx.type({
    id: "kept",
    title: "Saved copy",
    plural: "Saved copies",
    description: "Readable copies of pages that you named, with what they said earlier",
    filters: ["date"],
    actions: {
      stopChecking: {
        title: "Pause checking",
        description: "The copy and its versions stay",
        when: { checking: [""] },
        run: () => ({ set: { checking: "Off" }, message: "This page is no longer checked." }),
      },
      resumeChecking: {
        title: "Resume checking",
        description: "Check this page again while it is in use",
        when: { checking: ["Off"] },
        run: () => ({ set: { checking: "" }, message: "This page is checked again." }),
      },
    },
  });
});
