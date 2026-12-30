/** The debug log's route names (inbox-route-names.ts): a slow line says which route, and never an id or a word. */
import { expect, test } from "bun:test";
import { inboxRouteName } from "./inbox-route-names";
import { windowRoutesFromCode } from "./inbox-window-routes";

const MARK = "Zebracorn";

test("every route in the server's code is named, here and through a linked computer, with nothing of the address in it", () => {
  const { routes, families } = windowRoutesFromCode();
  const inbox = routes.filter((route) => route.startsWith("/api/inbox/") && !/^\/api\/inbox\/(m|device)\//.test(route));
  expect(inbox.length).toBeGreaterThan(100);
  const wrong = [...inbox, ...families].flatMap((route) => {
    const rest = families.includes(route) ? `/${MARK}` : "";
    return [route, route.replace("/api/inbox/", `/api/inbox/m/${MARK}/`)]
      .map((address) => ({ address, name: inboxRouteName(`${address.replaceAll(":id", MARK)}${rest}?q=${MARK}`) }))
      .filter(({ name }) => name.includes(MARK) || name === "/api/inbox/*" || name === "/api/inbox/m/:id/*");
  });
  expect(wrong).toEqual([]);
  expect(inboxRouteName(`/api/inbox/m/${MARK}/threads/${MARK}/seen`)).toBe("/api/inbox/m/:id/threads/:id/seen");
});

test("an address the server doesn't know stays `*`", () => {
  expect(inboxRouteName(`/api/inbox/${MARK}`)).toBe("/api/inbox/*");
  expect(inboxRouteName(`/api/inbox/m/${MARK}/${MARK}/x`)).toBe("/api/inbox/m/:id/*");
  expect(inboxRouteName(`/api/${MARK}`)).toBe("/api/*");
  expect(inboxRouteName(`/${MARK}/x`)).toBe("/*/*");
});
