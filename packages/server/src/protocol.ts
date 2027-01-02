import { z } from "zod";

/** Everything the server sees. Names, paths and content are opaque to it. */

export const PROTOCOL = 1;
export const MIN_PROTOCOL = 1;

export const serverInfoSchema = z.object({
  service: z.literal("sowuu"),
  protocol: z.int().nonnegative(),
  minProtocol: z.int().nonnegative().optional(),
});

/** For people and programs that watch the server. Devices do not need it. */
export interface Health {
  /** `failing` if any part is. */
  status: PartHealth;
  version: string;
  /** When the server was started, as an ISO date. */
  started: string;
  database: PartHealth;
  /** Where the content is kept: the disk or S3. */
  storage: PartHealth;
}
export type PartHealth = "ok" | "failing";

const opaque = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const base64 = z.base64();

export const deviceSchema = z.object({
  id: opaque,
  /** Name and signing key, sealed with the space key so that only members can add one. */
  record: base64,
});

export const grantSchema = z.object({
  id: opaque,
  /** SHA-256 of the secret that proves the holder knows the code. */
  authHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The space's keys, sealed with a key derived from the same code. */
  sealedKeys: base64,
  /** Seconds. Omitted for recovery codes. */
  expiresIn: z.number().int().positive().max(86_400).optional(),
});

export const createSpaceSchema = z.object({
  space: opaque,
  device: deviceSchema,
  recovery: grantSchema,
});

export const openGrantSchema = z.object({ id: opaque, auth: base64 });
export const joinSchema = openGrantSchema.extend({ device: deviceSchema });

export const commitSchema = z.object({
  /** Keyed hash of the resource address. */
  resource: opaque,
  revision: opaque,
  /** The server accepts the commit only when this is still the latest revision. */
  parent: opaque.nullable(),
  /** The sealed revision: address, file names, hashes. */
  payload: base64,
  signature: base64,
  blobs: z.array(opaque).max(100_000),
  /** A later transient revision may replace this one and release its content. */
  transient: z.boolean(),
});

export type NewCommit = z.infer<typeof commitSchema>;
/**
 * The place of a commit in the order of the server. The mark is random: a server that was restored from
 * a backup gives numbers again, but never the same mark.
 */
export interface Place {
  seq: number;
  mark: string;
}
export type Commit = Omit<NewCommit, "blobs" | "transient"> & Place & { device: string };
export type Grant = z.infer<typeof grantSchema>;
export type SealedDevice = z.infer<typeof deviceSchema>;

export interface Membership {
  space: string;
  /** Authorizes this device. The server stores only its hash. */
  token: string;
}
export interface OpenedGrant {
  space: string;
  sealedKeys: string;
}
export interface Changes {
  /** Latest revision of each resource that changed after the cursor, in server order. */
  commits: Commit[];
  more: boolean;
  /** Latest revisions still on the server after this page. Omitted by older servers. */
  remaining?: number;
  /** The server lacks the newest commit that the device knows of: it was restored from a backup. */
  isRestored?: boolean;
}
export type CommitResult = ({ status: "accepted" } & Place) | { status: "behind" };
export interface MissingBlobs {
  missing: string[];
}
/** Sizes of the sealed content of a space, in bytes. Servers until 0.6.1 do not say them. */
export interface Usage {
  /** What the present revisions need, and those that are kept as history. */
  used: number;
  /** What nothing needs any more. It is deleted after a day. */
  leaving: number;
}
export interface DeviceInfo extends SealedDevice {
  joined: number;
  lastSeen: number;
  revoked: boolean;
}
