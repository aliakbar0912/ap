import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  generateApiKey,
  hashPassword,
  initEncryption,
  isValidApiKeyShape,
  sha256Hex,
  verifyPassword
} from "../../src/crypto";

initEncryption("a".repeat(64));

describe("crypto", () => {
  const key = "a".repeat(64);

  it("round-trips AES-256-GCM secrets", () => {
    const secret = "wordpress_logged_in_abc=secretvalue; cookie2=xyz";
    const enc = encryptSecret(secret);
    expect(enc).not.toContain("secretvalue");
    expect(decryptSecret(enc)).toBe(secret);
  });

  it("returns null for tampered payloads", () => {
    const enc = encryptSecret("hello");
    const buf = Buffer.from(enc, "base64");
    buf[buf.length - 1] ^= 0xff;
    expect(decryptSecret(buf.toString("base64"))).toBeNull();
  });

  it("returns null for a wrong key", () => {
    const enc = encryptSecret("hello");
    initEncryption("b".repeat(64));
    expect(decryptSecret(enc)).toBeNull();
    initEncryption(key);
    expect(decryptSecret(enc)).toBe("hello");
  });

  it("generates valid API keys with stable hashes", () => {
    const { key: apiKey, prefix, hash } = generateApiKey();
    expect(isValidApiKeyShape(apiKey)).toBe(true);
    expect(prefix.startsWith("sk-veobridge-")).toBe(true);
    expect(hash).toBe(sha256Hex(apiKey));
    expect(hash).not.toBe(apiKey);
    expect(isValidApiKeyShape("sk-veobridge-short")).toBe(false);
  });

  it("hashes and verifies passwords with scrypt", () => {
    const stored = hashPassword("correct horse battery staple");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("correct horse battery staple", stored)).toBe(true);
    expect(verifyPassword("wrong password", stored)).toBe(false);
    expect(verifyPassword("x", "garbage")).toBe(false);
  });
});
