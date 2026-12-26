import type { Client } from "@sowuu/core/ipc";

/** A resource with everything the core knows about it. */
export type FullResource = NonNullable<Awaited<ReturnType<Client["read"]>>>;

export const isImage = (path: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);
