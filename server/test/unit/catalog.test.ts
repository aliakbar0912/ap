import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureStaticModels } from "../../src/upstream/catalog";
import { get, openDb } from "../../src/db";

/**
 * Models must never go dark because of a transient discovery failure:
 * when the upstream does not answer, the previous enabled state is preserved.
 * Only a real upstream answer (e.g. generator page restructured) may disable.
 */

function fakeDiscovery(surface: any): any {
  return {
    base: "https://upstream.test",
    current: async () => surface,
    refresh: async () => surface,
    getAjax: async () => surface.ajax,
    getChatProxyUrl: async () => null,
    unmappedModelIds: () => [],
    getVoices: async () => []
  };
}

const HEALTHY = (modelCount = 1) => ({
  reachable: true,
  ajax: { ajaxUrl: "https://upstream.test/wp-admin/admin-ajax.php", nonce: "nonce123" },
  ajaxAttempted: true,
  models: Array.from({ length: modelCount }, (_, i) => ({ id: `m${i}` })),
  chatConfig: null,
  checkedAt: Date.now()
});

const UNREACHABLE = {
  reachable: false,
  ajax: null,
  ajaxAttempted: false,
  models: [],
  chatConfig: null,
  checkedAt: Date.now()
};

const RESTRUCTURED = {
  // page answered but no ajax object found → real signal that the surface changed
  reachable: true,
  ajax: null,
  ajaxAttempted: true,
  models: [{ id: "m0" }],
  chatConfig: null,
  checkedAt: Date.now()
};

let dataDir = "";

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "veobridge-catalog-"));
  openDb(dataDir);
});

afterAll(() => {
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* open sqlite handle on some platforms */
  }
});

describe("ensureStaticModels resilience", () => {
  it("enables models when the upstream is healthy", async () => {
    await ensureStaticModels(fakeDiscovery(HEALTHY()));
    expect(get("SELECT enabled FROM models WHERE id = 'veo-video'")!.enabled).toBe(1);
    expect(get("SELECT enabled FROM models WHERE id = 'nano-banana'")!.enabled).toBe(1);
    expect(get("SELECT enabled FROM models WHERE id = 'tts'")!.enabled).toBe(1);
    expect(get("SELECT enabled FROM models WHERE id = 'seedance-video'")!.enabled).toBe(0);
  });

  it("preserves enabled state through transient discovery failures", async () => {
    await ensureStaticModels(fakeDiscovery(UNREACHABLE));
    expect(get("SELECT enabled FROM models WHERE id = 'veo-video'")!.enabled).toBe(1);
    expect(get("SELECT enabled FROM models WHERE id = 'nano-banana'")!.enabled).toBe(1);
    expect(get("SELECT enabled FROM models WHERE id = 'tts'")!.enabled).toBe(1);
  });

  it("disables only when the upstream genuinely answers without the generator surface", async () => {
    await ensureStaticModels(fakeDiscovery(RESTRUCTURED));
    expect(get("SELECT enabled FROM models WHERE id = 'veo-video'")!.enabled).toBe(0);
    expect(get("SELECT enabled FROM models WHERE id = 'nano-banana'")!.enabled).toBe(0);
    // TTS does not depend on the admin-ajax surface → stays up
    expect(get("SELECT enabled FROM models WHERE id = 'tts'")!.enabled).toBe(1);
  });

  it("re-enables automatically on recovery", async () => {
    await ensureStaticModels(fakeDiscovery(HEALTHY()));
    expect(get("SELECT enabled FROM models WHERE id = 'veo-video'")!.enabled).toBe(1);
    expect(get("SELECT enabled FROM models WHERE id = 'seedance-video'")!.enabled).toBe(0);
    expect(get("SELECT enabled FROM models WHERE id = 'tts'")!.enabled).toBe(1);
  });

  it("starts disabled (not enabled) on first boot with no upstream answer", async () => {
    const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "veobridge-catalog-fresh-"));
    try {
      openDb(freshDir);
      await ensureStaticModels(fakeDiscovery(UNREACHABLE));
      expect(get("SELECT enabled FROM models WHERE id = 'veo-video'")!.enabled).toBe(0);
      expect(get("SELECT enabled FROM models WHERE id = 'tts'")!.enabled).toBe(0);
    } finally {
      try {
        fs.rmSync(freshDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });
});
