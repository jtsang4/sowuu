import { defineCollector } from "@sowuu/sdk";

/** The service turns a longer message into a file. */
const MOST_BYTES = 4000;

/** Cuts between characters. */
function shortened(text: string): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= MOST_BYTES) return text;
  const start = new TextDecoder().decode(bytes.subarray(0, MOST_BYTES), { stream: true });
  return `${start}…`;
}

export default defineCollector((ctx) => {
  ctx.notifier({
    id: "phone",
    title: "Phone (ntfy)",
    description: "Messages in the app ntfy. It is free and needs no account.",
    params: {
      topic: {
        type: "string",
        label: "Topic",
        description:
          "The name that you subscribe to in the app. Whoever knows it can read your messages, so choose a long one that nobody can guess.",
        required: true,
      },
      server: { type: "string", label: "Server", default: "https://ntfy.sh" },
    },
    readers: ({ server }) => new URL(server as string).host,
    async send({ params: { topic, server }, title, until, text, signal }) {
      const message = shortened([until, text].filter(Boolean).join("\n\n"));
      // As JSON, because a header cannot have a title in every language.
      const response = await fetch(new URL(server as string), {
        method: "POST",
        body: JSON.stringify({ topic, title, message }),
        signal,
      });
      if (!response.ok) throw new Error(`The service answers ${response.status}`);
    },
  });
});
