import crypto from "node:crypto";

let keyBuffer: Buffer | null = null;

export function initEncryption(keyHex: string): void {
  const buf = Buffer.from(keyHex, "hex");
  if (buf.length !== 32) {
    throw new Error("Encryption key must be 32 bytes (64 hex chars)");
  }
  keyBuffer = buf;
}

function getKey(): Buffer {
  if (!keyBuffer) throw new Error("Encryption not initialised");
  return keyBuffer;
}

/** AES-256-GCM. Returns base64(iv(12) | tag(16) | ciphertext). */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

/** Returns null when the payload cannot be decrypted (wrong key / corrupt). */
export function decryptSecret(enc: string): string | null {
  try {
    const raw = Buffer.from(enc, "base64");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ct = raw.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

const KEY_PREFIX = "sk-veobridge-";

export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const secret = crypto.randomBytes(24).toString("hex");
  const key = `${KEY_PREFIX}${secret}`;
  return { key, prefix: key.slice(0, KEY_PREFIX.length + 6), hash: sha256Hex(key) };
}

export function isValidApiKeyShape(key: string): boolean {
  return key.startsWith(KEY_PREFIX) && key.length === KEY_PREFIX.length + 48;
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function uuidv4(): string {
  return crypto.randomUUID();
}

/** scrypt password hash: "scrypt$N$salt$hash" */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const hash = crypto.scryptSync(password, salt, 64, { N });
  return `scrypt$${N}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const salt = Buffer.from(parts[2], "hex");
  const expected = Buffer.from(parts[3], "hex");
  const actual = crypto.scryptSync(password, salt, expected.length, { N });
  return crypto.timingSafeEqual(actual, expected);
}

export function estimateTokens(text: string): number {
  // Rough approximation only - upstream does not report token usage.
  return Math.max(1, Math.ceil((text ?? "").length / 4));
}
