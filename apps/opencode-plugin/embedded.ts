import { recoverNativeFetchConstructors } from "./fetch-shim";
import {
  waitForPlanReviewCloseDelay,
  waitForPlanReviewDecision,
} from "@plannotator/shared/plan-review-lifecycle";
import {
  getAnnotateApprovedWithNotesPrompt,
  getAnnotateMessageFeedbackPrompt,
} from "@plannotator/shared/prompts";
import { deliverOpenCodePrompt } from "./prompt-delivery-error";
import { scheduleOpenCodeDailyPing } from "./daily-ping";
import type { SessionBridge } from "@plannotator/ai/session-bridge";

export interface EmbeddedPlanReviewInput {
  client: any;
  planContent: string;
  sharingEnabled: boolean;
  shareBaseUrl?: string;
  pasteApiUrl?: string;
  htmlContent: string;
  timeoutSeconds: number | null;
  abortSignal?: AbortSignal;
  logReady: (url: string, isRemote: boolean, port: number) => void;
  /** "Ask this session": in-process bridge to the session (quick answers while the plan waits). */
  sessionBridge?: SessionBridge;
  /** The host can register the `plannotator` tool: serverConfig advertises its switch. */
  opencodeToolCapable?: boolean;
}

export interface EmbeddedPlanReviewResult {
  approved: boolean;
  feedback?: string;
  savedPath?: string;
  agentSwitch?: string;
  answersOnly?: boolean;
}

async function loadPlanServer() {
  recoverNativeFetchConstructors();
  return await import("@plannotator/server");
}

async function loadCommandHandlers() {
  recoverNativeFetchConstructors();
  return await import("./commands");
}

export async function deliverEmbeddedAnnotateMessagePrompt(input: {
  client: any;
  sessionId: string;
  approved: boolean;
  feedback: string;
  /** The agent that wrote the annotated message, when known and addressable (#1612). */
  agent?: string;
}): Promise<void> {
  const text = input.approved
    ? getAnnotateApprovedWithNotesPrompt("opencode", undefined, {
        feedback: input.feedback,
      })
    : getAnnotateMessageFeedbackPrompt("opencode", undefined, {
        feedback: input.feedback,
      });

  await deliverOpenCodePrompt({
    client: input.client,
    prompt: {
      path: { id: input.sessionId },
      body: {
        ...(input.agent && { agent: input.agent }),
        parts: [{ type: "text", text }],
      },
    },
    failureMessage: input.approved
      ? "Could not deliver approved annotation notes to the OpenCode session."
      : "Could not deliver annotation feedback to the OpenCode session.",
  });
}

export async function runEmbeddedPlanReview(
  input: EmbeddedPlanReviewInput,
): Promise<EmbeddedPlanReviewResult> {
  input.abortSignal?.throwIfAborted();
  const { startPlannotatorServer, handleServerReady } = await loadPlanServer();
  // The daily ping (daily-ping.ts): in the background, never awaited.
  scheduleOpenCodeDailyPing("plan");
  const { listOpenCodeSession } = await import("./session-registry");
  const { detectProjectName } = await import("@plannotator/server/project");
  const { inProcessHighlighter } = await import("@plannotator/server/code-highlighter-in-process");
  const server = await startPlannotatorServer({
    highlighter: inProcessHighlighter,
    plan: input.planContent,
    origin: "opencode",
    sharingEnabled: input.sharingEnabled,
    shareBaseUrl: input.shareBaseUrl,
    pasteApiUrl: input.pasteApiUrl,
    htmlContent: input.htmlContent,
    opencodeClient: input.client,
    sessionBridge: input.sessionBridge,
    // submit_plan's executor delivers an approval's feedback as the
    // approved-with-notes prompt.
    approvalNotesSupported: true,
    ...(input.opencodeToolCapable ? { opencodeToolCapable: true } : {}),
    onReady: async (url, isRemote, port) => {
      // announce: false. This runs in OpenCode's own process, sharing stderr
      // with its TUI renderer, and input.logReady already shows the URL (a
      // toast on OpenCode 1, a transcript notice on OpenCode 2).
      await handleServerReady(url, isRemote, port, { announce: false });
      input.logReady(url, isRemote, port);
    },
  });

  const timeoutMs = input.timeoutSeconds === null ? null : input.timeoutSeconds * 1000;
  let unlist = () => {};
  try {
    unlist = listOpenCodeSession(server, "plan", await detectProjectName().catch(() => null));
    const result = await waitForPlanReviewDecision({
      waitForDecision: server.waitForDecision,
      timeoutMs,
      timeoutResult: {
        approved: false,
        feedback: `[Plannotator] No response within ${input.timeoutSeconds} seconds. Port released automatically. Please call submit_plan again.`,
      },
      signal: input.abortSignal,
    });

    await waitForPlanReviewCloseDelay(1500, input.abortSignal);
    return result;
  } finally {
    unlist();
    await server.stop();
  }
}

export async function handleEmbeddedCommand(
  command: string,
  event: any,
  deps: {
    client: any;
    htmlContent: string;
    reviewHtmlContent: string;
    reviewDiagramEngineDir?: string;
    getSharingEnabled: () => Promise<boolean>;
    getShareBaseUrl: () => string | undefined;
    getPasteApiUrl: () => string | undefined;
    directory?: string;
  },
): Promise<{ approved?: boolean; feedback?: string | null; agent?: string }> {
  const {
    handleReviewCommand,
    handleAnnotateCommand,
    handleAnnotateLastCommand,
  } = await loadCommandHandlers();

  if (command === "plannotator-last") {
    return await handleAnnotateLastCommand(event, deps) ?? {};
  }

  if (command === "plannotator-annotate") {
    await handleAnnotateCommand(event, deps);
    return {};
  }

  if (command === "plannotator-review") {
    await handleReviewCommand(event, deps);
    return {};
  }

  return {};
}
