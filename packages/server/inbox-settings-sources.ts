/**
 * `GET /api/inbox/settings/sources`: which settings the person's config file holds (`set`: each key, and each field of
 * an object key as `key.field`), so `plannotator inbox settings` can tell a chosen value from the default. Key names
 * only, never a value.
 */
export function inboxSettingsSources(config: object): { set: string[] } {
  const set: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) continue;
    set.push(key);
    if (value && typeof value === "object" && !Array.isArray(value)) for (const [field, v] of Object.entries(value)) if (v !== undefined) set.push(`${key}.${field}`);
  }
  return { set: set.sort() };
}
