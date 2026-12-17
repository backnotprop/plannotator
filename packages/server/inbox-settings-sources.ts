/**
 * `GET /api/inbox/settings/sources`: which settings the person's config file holds (`set`: each key, and each field of
 * an object key as `key.field`), so `plannotator inbox settings` can tell a chosen value from the default. Key names
 * only, never a value. A field is named only when it is a setting's own word (`theme.mode`), never a record's key such
 * as a linked computer's id or a host.
 */
const FIELD = /^[a-z][A-Za-z]*$/;

export function inboxSettingsSources(config: object): { set: string[] } {
  const set: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) continue;
    set.push(key);
    if (value && typeof value === "object" && !Array.isArray(value)) for (const [field, v] of Object.entries(value)) if (v !== undefined && FIELD.test(field)) set.push(`${key}.${field}`);
  }
  return { set: set.sort() };
}
