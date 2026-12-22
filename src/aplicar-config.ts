import { isDeepStrictEqual } from "node:util";
import type { Config } from "./config.ts";

/**
 * Copies `next` onto `target` section by section, in place: every part of the app holds a
 * reference to `config` or to one of its sections. Returns the sections that changed.
 */
export function applyConfig(target: Config, next: Config): Set<keyof Config> {
  const changed = new Set<keyof Config>();
  for (const name of Object.keys(next) as Array<keyof Config>) {
    const section = target[name] as unknown as Record<string, unknown>;
    const incoming = next[name] as unknown as Record<string, unknown>;
    if (isDeepStrictEqual(section, incoming)) continue;
    changed.add(name);
    for (const key of Object.keys(section)) {
      if (!Object.hasOwn(incoming, key)) delete section[key];
    }
    // Equal nested values keep their reference (moderation refolds only when the list is another one).
    for (const [key, value] of Object.entries(incoming)) {
      if (!isDeepStrictEqual(section[key], value)) section[key] = value;
    }
  }
  return changed;
}
