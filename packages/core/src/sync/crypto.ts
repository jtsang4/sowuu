import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { z } from "zod";
import { PROBLEMS } from "../messages.ts";
import { isSpaceName } from "../names.ts";

/**
 * Sealed format, version 1:
 * `version(1) | key ID(4) | salt(32) | AES-256-GCM ciphertext | tag(16)`
 *
 * Each object has its own key, derived from the space key and a random salt, so the constant nonce is
 * never used twice with one key. The plaintext starts with a byte that says whether it is compressed.
 */
const VERSION = 1;
const HEADER = 1 + 4 + 32;
const TAG = 16;
const NONCE = Buffer.alloc(12);

export const keyringSchema = z.object({
  /** Key for new content. */
  current: z.string(),
  /** All keys by ID, so that content sealed before a key change stays readable. */
  keys: z.record(z.string().regex(/^[0-9a-f]{8}$/), z.string()),
  /** Hides addresses. It never changes, or resources would lose their identity. */
  names: z.string(),
});
export type Keyring = z.infer<typeof keyringSchema>;

export function createKeyring(): Keyring {
  const id = randomBytes(4).toString("hex");
  return {
    current: id,
    keys: { [id]: randomBytes(32).toString("base64") },
    names: randomBytes(32).toString("base64"),
  };
}

function derive(key: Uint8Array, salt: Uint8Array, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", key, salt, `sowuu/v1/${info}`, 32));
}

/** `context` is authenticated: content cannot be moved to another place without being noticed. */
export function seal(keyring: Keyring, context: string, content: Uint8Array): Buffer {
  return sealWith(keyring.current, spaceKey(keyring, keyring.current), context, content);
}

export class NewerContent extends Error {
  constructor() {
    super(PROBLEMS.newer);
  }
}

export function open(keyring: Keyring, context: string, sealed: Uint8Array): Buffer {
  const data = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  return openWith(keyring, context, data);
}

function spaceKey(keyring: Keyring, id: string): Buffer {
  const key = keyring.keys[id];
  if (!key) throw new Error("This content uses a key this device does not have");
  return Buffer.from(key, "base64");
}

function sealWith(keyId: string, key: Uint8Array, context: string, content: Uint8Array): Buffer {
  const salt = randomBytes(32);
  const header = Buffer.concat([Buffer.from([VERSION]), Buffer.from(keyId, "hex"), salt]);
  const packed = content.length > 200 ? zstdCompressSync(content) : content;
  const compressed = packed.length < content.length;
  const cipher = createCipheriv("aes-256-gcm", derive(key, salt, "content"), NONCE);
  cipher.setAAD(Buffer.concat([header, Buffer.from(context)]));
  return Buffer.concat([
    header,
    cipher.update(Buffer.from([Number(compressed)])),
    cipher.update(compressed ? packed : content),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

function openWith(keys: Keyring | Uint8Array, context: string, data: Buffer): Buffer {
  if (data[0]! > VERSION) throw new NewerContent();
  if (data[0] !== VERSION || data.length < HEADER + TAG + 1)
    throw new Error("The content is damaged");
  const key = keys instanceof Uint8Array ? keys : spaceKey(keys, data.toString("hex", 1, 5));
  const header = data.subarray(0, HEADER);
  const cipher = createDecipheriv("aes-256-gcm", derive(key, header.subarray(5), "content"), NONCE);
  cipher.setAAD(Buffer.concat([header, Buffer.from(context)]));
  cipher.setAuthTag(data.subarray(-TAG));
  let plain: Buffer;
  try {
    plain = Buffer.concat([cipher.update(data.subarray(HEADER, -TAG)), cipher.final()]);
  } catch {
    throw new Error("The content was changed or moved outside Sowuu");
  }
  return plain[0] === 1 ? zstdDecompressSync(plain.subarray(1)) : plain.subarray(1);
}

/** Opaque, stable name for something the server must be able to tell apart. */
export function hideName(keyring: Keyring, kind: "resource" | "blob", name: string): string {
  const hmac = createHmac("sha256", Buffer.from(keyring.names, "base64"));
  return hmac.update(`${kind}\0${name}`).digest("base64url").slice(0, 32);
}

export interface SigningKeys {
  publicKey: string;
  privateKey: string;
}

export function createSigningKeys(): SigningKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

export function signContent(privateKey: string, content: Uint8Array): string {
  const der = Buffer.from(privateKey, "base64");
  const key = createPrivateKey({ key: der, type: "pkcs8", format: "der" });
  return sign(null, content, key).toString("base64");
}

export function isSignedBy(publicKey: string, content: Uint8Array, signature: string): boolean {
  const der = Buffer.from(publicKey, "base64");
  const key = createPublicKey({ key: der, type: "spki", format: "der" });
  return verify(null, content, key, Buffer.from(signature, "base64"));
}

/** What a recovery code or an invitation gives access to. All of it derives from the secret. */
export interface Access {
  id: string;
  auth: string;
  authHash: string;
}

const NO_SALT = Buffer.alloc(0);

export function accessOf(secret: Uint8Array): Access {
  const auth = derive(secret, NO_SALT, "auth");
  return {
    id: derive(secret, NO_SALT, "id").toString("base64url").slice(0, 22),
    auth: auth.toString("base64"),
    authHash: createHash("sha256").update(auth).digest("hex"),
  };
}

export function sealKeyring(secret: Uint8Array, space: string, keyring: Keyring): string {
  const key = derive(secret, NO_SALT, "keys");
  const content = Buffer.from(JSON.stringify(keyring));
  return sealWith("00000000", key, `keys|${space}`, content).toString("base64");
}

export function openKeyring(secret: Uint8Array, space: string, sealed: string): Keyring {
  const key = derive(secret, NO_SALT, "keys");
  const content = openWith(key, `keys|${space}`, Buffer.from(sealed, "base64"));
  return keyringSchema.parse(JSON.parse(content.toString()));
}

const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 160 random bits as eight groups of four characters, easy to write down. */
export function createRecoveryCode(): string {
  const bits = BigInt(`0x${randomBytes(20).toString("hex")}`);
  const chars = Array.from(
    { length: 32 },
    (_, i) => CODE_ALPHABET[Number((bits >> BigInt(5 * i)) & 31n)],
  );
  return (chars.join("").match(/.{4}/g) as string[]).join("-");
}

export function recoverySecret(code: string): Buffer {
  const text = code
    .toUpperCase()
    .replaceAll("O", "0")
    .replace(/[IL]/g, "1")
    .replace(/[^0-9A-Z]/g, "");
  if (!/^[0-9A-HJKMNP-TV-Z]{32}$/.test(text)) {
    throw new Error("A recovery code has 32 letters and digits");
  }
  return Buffer.from(text);
}

const INVITE_PREFIX = "sowuu-invite-";
const inviteSchema = z.object({
  u: z.url({ protocol: /^https?$/ }),
  n: z.string().refine(isSpaceName),
  k: z.string(),
});

export interface Invite {
  server: string;
  /** Local name of the space, for example `personal`. */
  name: string;
  secret: Buffer;
}

export function formatInvite({ server, name, secret }: Invite): string {
  const json = JSON.stringify({ u: server, n: name, k: secret.toString("base64url") });
  return INVITE_PREFIX + Buffer.from(json).toString("base64url");
}

export function parseInvite(text: string): Invite {
  try {
    const encoded = text.trim().slice(INVITE_PREFIX.length);
    const data = inviteSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString()));
    return { server: data.u, name: data.n, secret: Buffer.from(data.k, "base64url") };
  } catch {
    throw new Error("This is not a complete invitation. Copy it again from the other device.");
  }
}
