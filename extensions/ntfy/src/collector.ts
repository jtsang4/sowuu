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

function address(server: unknown, topic: unknown) {
  if (typeof topic !== "string" || !/^[a-zA-Z0-9_-]+$/.test(topic))
    throw new Error("Use one subscription name with letters, digits, underscores or hyphens.");
  const url = new URL(String(server));
  const local = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.href !== url.origin + "/")
    throw new Error("Use the HTTPS address of the server without a path, login or query.");
  return url;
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
    readers: ({ server, topic }) => address(server, topic).host,
    async send({ params: { topic, server }, title, until, text, signal }) {
      const message = shortened([until, text].filter(Boolean).join("\n\n"));
      // As JSON, because a header cannot have a title in every language.
      const response = await fetch(address(server, topic), {
        redirect: "error",
        method: "POST",
        body: JSON.stringify({ topic, title, message }),
        signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    },
  });
});
