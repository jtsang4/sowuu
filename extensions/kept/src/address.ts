/** What counts as an address that can be kept. */
import { linkKey } from "@sowuu/sdk";

/** Names of parts that let whoever has the address in. */
const SECRET =
  /token|secret|passw|signature|credential|session|ticket|jwt|api[-_]?key|^(?:sig|sign|key|auth|code|pwd|otp|sid)$|^x-(?:amz|goog)-/i;

/** Google's terms for AI tools forbid to keep copies from these after the connection ends. */
const GOOGLE = /^(?:docs|drive|sheets|slides|forms|mail|calendar|meet|keep|chat)\.google\.com$/;

/** The address as it is stored, opened and shown. Throws with what the person can do instead. */
export function clean(raw: string): string {
  const text = raw.trim();
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text))
    throw new Error("Give a full address that begins with http:// or https://.");
  const url = new URL(text);
  if (GOOGLE.test(url.hostname))
    throw new Error(
      "Sowuu does not keep copies from Google Workspace, because Google's terms for AI tools forbid it.",
    );
  // Some apps have all their pages behind `#/`.
  if (!/^#!?\//.test(url.hash)) url.hash = "";
  const secret = url.username || url.password ? "a login" : secretIn(url);
  if (secret)
    throw new Error(
      `The address contains ${secret}, which can let others in, so it is not kept. Use the address without it. ` +
        "If the page cannot be read that way, save its text to a file and hand that in with --from.",
    );
  // What `linkKey` ignores says only where the reader came from.
  url.search = url.search
    .slice(1)
    .split("&")
    .filter((field) => linkKey(`https://a.example?${field}`) !== "a.example")
    .join("&");
  return url.href;
}

function secretIn(url: URL): string | null {
  const names = [url.search, url.hash.replace(/^[^?]*/, "")].flatMap((part) => [
    ...new URLSearchParams(part).keys(),
  ]);
  const name = names.find((n) => SECRET.test(n));
  return name === undefined ? null : `\`${name}\``;
}

/** Where something leads, without credentials or query parts that can be secret. */
export function withoutQuery(address: string): string {
  try {
    const url = new URL(address);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return address.replace(/[?#].*$/s, "");
  }
}

/** All addresses that a text names. */
export function addressesIn(text: string): Set<string> {
  const found = new Set<string>();
  for (const [link] of text.matchAll(/https?:\/\/[^\s<>()[\]"'`\\|，。；：！？、）】》」]+/g)) {
    try {
      found.add(clean(link.replace(/[.,;:!?*_]+$/, "")));
    } catch {
      // It cannot be kept, so nobody kept it.
    }
  }
  return found;
}
