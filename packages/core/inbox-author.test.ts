import { describe, expect, test } from "bun:test";
import { authorKind, describeAuthorForAgent, inboxAgentName, inboxAuthorShownName, INBOX_UNKNOWN_AUTHOR_FOR_AGENT, isAgentAuthor, isPersonAuthor } from "./inbox-types";

const person = { kind: "person" } as const;
const agent = { kind: "agent", host: "claude-code", session: "ses_a", name: null } as const;
const namedAgent = { kind: "agent", host: "codex", session: "ses_b", name: "Release desk" } as const;
// A kind this build does not know: written by a newer build on another linked computer.
const unknown = { kind: "kind-from-a-newer-build", name: "Night build" };
const unknownUnnamed = { kind: "kind-from-a-newer-build" };

describe("author kinds", () => {
  test.each([
    [person, "person", true, false],
    [agent, "agent", false, true],
    [namedAgent, "agent", false, true],
    [unknown, "unknown", false, false],
    [unknownUnnamed, "unknown", false, false],
    [null, "unknown", false, false],
    [undefined, "unknown", false, false],
  ] as const)("%o reads as %s", (author, kind, isPerson, isAgent) => {
    expect(authorKind(author)).toBe(kind);
    expect(isPersonAuthor(author)).toBe(isPerson);
    expect(isAgentAuthor(author)).toBe(isAgent);
  });

  test("for every kind this build writes, the helpers answer exactly as the inline checks they replace", () => {
    for (const author of [person, agent, namedAgent]) {
      expect(isPersonAuthor(author)).toBe(author.kind === "person");
      expect(isPersonAuthor(author)).toBe(author.kind !== "agent");
      expect(isAgentAuthor(author)).toBe(author.kind === "agent");
    }
  });

  test("an unknown kind is never the person, though `kind !== \"agent\"` used to say so", () => {
    expect(unknown.kind !== "agent").toBe(true);
    expect(isPersonAuthor(unknown)).toBe(false);
    expect(isAgentAuthor(unknown)).toBe(false);
  });

  test("the record keeps the kind it arrived with", () => {
    const record = { kind: "kind-from-a-newer-build", name: "Night build" };
    authorKind(record);
    describeAuthorForAgent(record);
    inboxAuthorShownName(record);
    expect(record).toEqual({ kind: "kind-from-a-newer-build", name: "Night build" });
  });
});

describe("describeAuthorForAgent", () => {
  test("known kinds keep today's words", () => {
    expect(describeAuthorForAgent(person)).toBe("the person");
    expect(describeAuthorForAgent(agent)).toBe(inboxAgentName(agent));
    expect(describeAuthorForAgent(agent)).toBe("Claude Code");
    expect(describeAuthorForAgent(namedAgent)).toBe("Release desk");
  });

  test("an unknown kind gets one label that says it is not the person, whatever name it carries", () => {
    for (const author of [unknown, unknownUnnamed, { kind: "kind-from-a-newer-build", name: "the person" }]) {
      expect(describeAuthorForAgent(author)).toBe(INBOX_UNKNOWN_AUTHOR_FOR_AGENT);
    }
    expect(INBOX_UNKNOWN_AUTHOR_FOR_AGENT).toBe("someone this Inbox version does not recognise (not your person)");
  });
});

describe("inboxAuthorShownName", () => {
  test("the person is You, an agent its name, an unknown kind its own name or Unknown", () => {
    expect(inboxAuthorShownName(person)).toBe("You");
    expect(inboxAuthorShownName(agent)).toBe("Claude Code");
    expect(inboxAuthorShownName(unknown)).toBe("Night build");
    expect(inboxAuthorShownName(unknownUnnamed)).toBe("Unknown");
    expect(inboxAuthorShownName({ kind: "kind-from-a-newer-build", name: "  " })).toBe("Unknown");
  });
});
