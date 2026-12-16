/**
 * A Pi session-history answer (`getBranch`, `getEntries`, `getHeader`) the way a host gives it, for tests that
 * run the same cases on both kinds of host:
 *  - "sync": upstream Pi and Oh My Pi return the value at once;
 *  - "async": some Pi forks return a promise of it, guarded so that using the promise as the value (`length`,
 *    `filter`, `findIndex`, iteration, a property) throws. A read that forgets to await fails loudly instead of
 *    quietly seeing an empty history.
 */
export type HistoryHost = "sync" | "async";

export const HISTORY_HOSTS: readonly HistoryHost[] = ["sync", "async"];

const PROMISE_KEYS = new Set<PropertyKey>(["then", "catch", "finally", Symbol.toStringTag]);

export function historyAnswer<T>(host: HistoryHost, value: T): T {
	if (host === "sync") return value;
	const promise = Promise.resolve(value);
	const misuse = (key: PropertyKey): never => {
		throw new TypeError(`the session history is a promise on this host: await it before using ${String(key)}`);
	};
	return new Proxy(promise, {
		get(target, key) {
			if (!PROMISE_KEYS.has(key)) return misuse(key);
			const member = Reflect.get(target, key, target);
			return typeof member === "function" ? member.bind(target) : member;
		},
		has: (_target, key) => misuse(key),
	}) as unknown as T;
}
