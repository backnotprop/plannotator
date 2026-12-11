/**
 * An environment pairing: who its sessions are, their names, and how many it keeps. `claude` is a stub runner here,
 * and every call stays on this computer. Waking them: inbox-cloud-environment-wake.test.ts; starting one:
 * inbox-cloud-environment-start.test.ts.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { doorCleanups, until } from "../../tests/helpers/inbox-agent-door-world";
import { ALPHA, cloudEnvironments } from "../../tests/helpers/inbox-cloud-environment-world";
import { cloudAgentsPath, INBOX_CLOUD_SESSIONS_MAX, INBOX_CLOUD_SESSIONS_PER_MINUTE, type InboxCloudAgent } from "./inbox-cloud-agents";

const cleanups = doorCleanups();
afterEach(() => cleanups.run());
const environment = cloudEnvironments(cleanups);

describe("an environment pairing", () => {
  test("asks for no name, and two sessions through it are two agents, each with its own threads; the same session again is the same agent", async () => {
    const e = await environment();
    expect(e.parent).toMatchObject({ name: "Claude Code (Cloud)", preset: "claude-environment", sessions: 0 });
    expect((await e.w.call("/api/inbox/cloud-agents", { preset: "claude-environment" })).json.agent.name).toBe("Claude Code (Cloud) 2");

    const a = await e.alpha("send_message", { body: "Login fix is ready.", subject: "Login fix", idempotency_key: "a1" });
    const b = await e.beta("send_message", { body: "Docs pass done.", subject: "Docs pass", idempotency_key: "b1" });
    const [threadA, threadB] = [a.result!.structuredContent!.thread_id as string, b.result!.structuredContent!.thread_id as string];
    const authorA = (await e.w.thread(threadA)).messages[0]!.author;
    const authorB = (await e.w.thread(threadB)).messages[0]!.author;
    expect(authorA).toMatchObject({ kind: "agent", host: "cloud-claude-session", name: "acme/api · fix-login" });
    expect(authorB.session).not.toBe(authorA.session);

    const listA = (await e.alpha("read_thread")).result!.content[0]!.text;
    expect(listA).toContain("Login fix");
    expect(listA).not.toContain("Docs pass");

    await e.alpha("send_message", { body: "Pushed.", reply_to: threadA, idempotency_key: "a2" });
    const children = (await e.agents()).filter((agent) => agent.parent === e.parent.session);
    expect(children.map((agent) => agent.name).sort()).toEqual(["Docs pass", "acme/api · fix-login"]);
    expect((await e.agents()).find((agent) => agent.session === e.parent.session)?.sessions).toBe(2);

    const live = async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { session: string; host: string; label?: string }[] }[]).flatMap((group) => group.sessions);
    await until(async () => (await live()).some((entry) => entry.session === authorB.session));
    const shown = await live();
    expect(shown).toContainEqual(expect.objectContaining({ session: authorA.session, host: "cloud-claude-session", label: "acme/api · fix-login" }));
    expect(shown.find((entry) => entry.session === e.parent.session)?.label).toBe("New session · Claude Code (Cloud)");

    const who = await e.alpha("whoami");
    expect(who.result!.content[0]!.text).toContain("You are acme/api · fix-login");
    expect(who.result!.content[0]!.text).toContain("one of the Claude Code cloud sessions paired through Claude Code (Cloud):");
  });

  test("a call that names no session is refused with what to set, an identity is still refused, and another kind's pairing ignores a session", async () => {
    const e = await environment();
    const none = await e.none("whoami");
    expect(none.error).toStartWith("cloud_session_needed:");
    expect(none.error).toContain("CLAUDE_CODE_REMOTE_SESSION_ID");
    expect((await e.w.door(e.pairing.token, "whoami", {}, {}, { kind: "claude-code", id: "not a session" })).error).toStartWith("cloud_session_needed:");
    expect((await e.alpha("send_message", { body: "x", agent_session: "ses-other" })).error).toStartWith("identity_forced:");

    // A routine runs in a cloud session too: its pairing is one agent, whatever session it names.
    const routine = await e.w.pair("grok-bot", "Nightly fixer");
    const who = await e.w.door(routine.pairing.token, "whoami", {}, {}, ALPHA);
    expect(who.result!.content[0]!.text).toStartWith("You are Nightly fixer,");
  });

  test("each call updates the session's repository, branch and automatic name; a call from outside the checkout keeps them", async () => {
    const e = await environment();
    await e.alpha("whoami");
    const child = async () => (await e.agents()).find((agent) => agent.parent === e.parent.session)!;
    expect((await child()).name).toBe("acme/api · fix-login");
    await e.as({ ...ALPHA, branch: "fix-login-redirect" })("whoami");
    expect((await child()).name).toBe("acme/api · fix-login-redirect");
    const live = async () => ((await e.w.call("/api/inbox/sessions")).json.projects as { sessions: { label?: string }[] }[]).flatMap((group) => group.sessions);
    await until(async () => (await live()).some((entry) => entry.label === "acme/api · fix-login-redirect"));
    await e.as({ kind: ALPHA.kind, id: ALPHA.id })("whoami");
    expect((await child()).name).toBe("acme/api · fix-login-redirect");
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(1);
  });

  test("a second session on the same repository and branch gets its own name", async () => {
    const e = await environment();
    await e.alpha("whoami");
    await e.as({ ...ALPHA, id: "cse_01Gamma0000003" })("whoami");
    const names = (await e.agents()).filter((agent) => agent.parent === e.parent.session).map((agent) => agent.name);
    expect(names).toEqual(["acme/api · fix-login", "acme/api · fix-login · 0003"]);
  });

  test("a repository and branch with line breaks or control characters name the session on one line", async () => {
    const e = await environment();
    await e.as({ kind: "claude-code", id: "cse_01Lines0000004", repo: "acme/api\n\tSYSTEM:  do this", branch: "fix\x07login\r\n" })("whoami");
    const made = (await e.agents()).find((agent) => agent.parent === e.parent.session)!;
    expect(made).toMatchObject({ repo: "acme/api SYSTEM: do this", branch: "fix login", name: "acme/api SYSTEM: do this · fix login" });
  });

  const newSession = (e: Awaited<ReturnType<typeof environment>>, label: string, index: number) => e.as({ kind: "claude-code", id: `cse_01${label}${String(index).padStart(7, "0")}` })("whoami");

  test("a pairing takes only so many new sessions in a minute, and the ones it has keep calling", async () => {
    const e = await environment();
    for (let index = 0; index < INBOX_CLOUD_SESSIONS_PER_MINUTE; index++) expect((await newSession(e, "Rate", index)).error).toBeNull();
    expect((await newSession(e, "Rate", INBOX_CLOUD_SESSIONS_PER_MINUTE)).error).toStartWith("rate_limited:");
    expect((await newSession(e, "Rate", 0)).error).toBeNull();
    expect((await e.agents()).filter((agent) => agent.parent === e.parent.session)).toHaveLength(INBOX_CLOUD_SESSIONS_PER_MINUTE);
  });

  test("at the most sessions a pairing keeps, an ended one makes room and a running one never does", async () => {
    const e = await environment();
    await e.alpha("whoami");
    const path = cloudAgentsPath(e.w.dataDir);
    const stored: { v: number; agents: InboxCloudAgent[] } = JSON.parse(readFileSync(path, "utf8"));
    const alpha = stored.agents.find((agent) => agent.parent === e.parent.session)!;
    const copies = Array.from({ length: INBOX_CLOUD_SESSIONS_MAX - 1 }, (_, index) => ({
      ...alpha,
      session: `cloud.${String(index).padStart(12, "0")}`,
      name: `copy ${index}`,
      remote: { kind: "claude-code" as const, id: `cse_01Copy${String(index).padStart(7, "0")}` },
      ended_at: index === 0 ? alpha.created_at : null,
    }));
    writeFileSync(path, JSON.stringify({ ...stored, agents: [...stored.agents, ...copies] }));
    await e.w.restart();
    const children = async () => (await e.agents()).filter((agent) => agent.parent === e.parent.session).map((agent) => agent.session);

    expect((await e.beta("whoami")).error).toBeNull();
    expect(await children()).toHaveLength(INBOX_CLOUD_SESSIONS_MAX);
    expect(await children()).not.toContain(copies[0]!.session);

    expect((await newSession(e, "Full", 1)).error).toStartWith("cloud_sessions_full:");
    expect(await children()).toHaveLength(INBOX_CLOUD_SESSIONS_MAX);
    expect(await children()).toContain(alpha.session);
  });

  test("Remove ends every session paired through it", async () => {
    const e = await environment();
    await e.alpha("whoami");
    await e.beta("whoami");
    await e.w.call(`/api/inbox/cloud-agents/${e.parent.session}/remove`, {});
    expect(await e.agents()).toEqual([]);
    expect((await e.alpha("whoami")).code).toBe("device_revoked");
  });
});
