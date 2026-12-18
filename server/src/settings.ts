import { getSetting, setSetting } from "./db";
import { DEFAULT_SETTINGS, SETTING_BOUNDS, type RuntimeSettings } from "./config";

/** Runtime settings persisted in SQLite (dashboard-editable, bounded). */
export function getRuntimeSettings(): RuntimeSettings {
  const raw = getSetting("runtime_settings");
  const overrides = raw ? JSON.parse(raw) : {};
  const merged: any = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof RuntimeSettings)[]) {
    const v = overrides[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      const [min, max] = SETTING_BOUNDS[key];
      merged[key] = Math.min(max, Math.max(min, v));
    }
  }
  return merged as RuntimeSettings;
}

export function setRuntimeSettings(patch: Partial<RuntimeSettings>): RuntimeSettings {
  const merged: any = { ...getRuntimeSettings() };
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const [min, max] = SETTING_BOUNDS[key as keyof RuntimeSettings];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    merged[key] = Math.min(max, Math.max(min, value));
  }
  setSetting("runtime_settings", JSON.stringify(merged));
  return merged as RuntimeSettings;
}
