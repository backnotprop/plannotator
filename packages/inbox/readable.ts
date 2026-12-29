/**
 * Reading a record from an Inbox that may write one of its fields in a way this window cannot read. A reader answers
 * the same object when all of it reads, and `undefined` when none does; a field that does not read is absent.
 */
import { object, type Said } from './listReadable';

export type Read<T> = (value: unknown) => T | undefined;
type Ruled<T> = { read: Read<NonNullable<T>>; absent?: T; nullable?: true; required?: true; need?: true };
type Optional<T, K extends keyof T> = Record<never, never> extends Pick<T, K> ? true : false;
type Rule<T, K extends keyof T> = Optional<T, K> extends true ? (null extends T[K] ? Ruled<T[K]> & { nullable: true } : Read<NonNullable<T[K]>>) : Ruled<T[K]> & { required: true };
/** One rule per field of `T`: the compiler asks for a new field's. */
export type Rules<T> = { [K in keyof Required<T>]: Rule<T, K> };

/** Text, and any set of words: one this build does not know stays as it is written. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const text: Read<any> = (value) => (typeof value === 'string' ? value : undefined);
export const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const flag: Read<any> = (value) => (typeof value === 'boolean' ? value : undefined);
export const oneOf = <T extends string>(...known: readonly T[]): Read<T> => (value) => (known.includes(value as T) ? (value as T) : undefined);

/** Optional, and null when it says nothing. */
export const orNull = <T>(read: Read<T>) => ({ read, nullable: true as const });
/** Always there, null when it says nothing. */
export const nullable = <T>(read: Read<T>) => ({ read, absent: null, nullable: true as const, required: true as const });
/** Always there, `absent` when it cannot be read. */
export const always = <T>(read: Read<T>, absent: NoInfer<T>) => ({ read, absent, required: true as const });
/** Without it there is no record. */
export const needed = <T>(read: Read<T>) => ({ read, required: true as const, need: true as const });

/** Every entry that reads; the same list when all do. */
export const list = <T>(read: Read<T>): Read<T[]> => (value) => {
  if (!Array.isArray(value)) return undefined;
  let kept: T[] | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const one = read(value[index]);
    if (kept === null && one === value[index] && one !== undefined) continue;
    kept ??= value.slice(0, index) as T[];
    if (one !== undefined) kept.push(one);
  }
  return kept ?? value;
};

/** Every value that reads, by its key. */
export const byKey = <T>(read: Read<T>): Read<Record<string, T>> => (value) => {
  const said = object(value);
  if (!said || Array.isArray(value)) return undefined;
  const all = Object.entries(said).map(([key, one]) => [key, read(one)] as const);
  return all.every(([key, one]) => one !== undefined && one === said[key]) ? (value as Record<string, T>) : (Object.fromEntries(all.filter(([, one]) => one !== undefined)) as Record<string, T>);
};

/** `bad`: told each field that did not read whole. */
export function record<T extends object>(rules: Rules<T>): (value: unknown, bad?: (field: keyof T) => void) => T | undefined {
  const all = new Map(Object.entries(rules).map(([field, rule]) => [field, typeof rule === 'function' ? { read: rule as Read<unknown> } : (rule as Ruled<unknown>)] as [string, Ruled<unknown>]));
  const required = [...all].filter(([, rule]) => rule.required);
  return (value, bad) => {
    const said = object(value);
    if (!said || Array.isArray(value)) return undefined;
    let next: Said | null = null;
    const put = (field: string, read: unknown, rule: Ruled<unknown>) => {
      next ??= { ...said };
      if (read !== undefined || rule.required) next[field] = read ?? rule.absent;
      else delete next[field];
      bad?.(field as keyof T);
    };
    for (const field in said) {
      const rule = all.get(field);
      const one = said[field];
      if (!rule || one === undefined || (one === null && rule.nullable)) continue;
      const read = rule.read(one);
      if (read === undefined && rule.need) return undefined;
      if (read !== one) put(field, read, rule);
    }
    for (const [field, rule] of required) {
      if (said[field] !== undefined) continue;
      if (rule.need) return undefined;
      put(field, undefined, rule);
    }
    return (next ?? value) as T;
  };
}
