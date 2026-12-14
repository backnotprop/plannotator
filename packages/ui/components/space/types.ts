import type { ReactNode } from "react";

export type SpaceStage = "writing" | "waiting" | "sent_back" | "started" | "done";

export type SpaceStepStatus = "todo" | "doing" | "done" | "needs_you" | "blocked" | "dropped";

export type SpaceTone = "neutral" | "good" | "risk" | "blocked";

export interface SpaceStatus {
  readonly word: string;
  readonly tone: SpaceTone;
  readonly text: string;
}

export interface SpaceStep {
  readonly id: string;
  readonly title: string;
  readonly status: SpaceStepStatus;
  /** For needs_you, what is needed; otherwise the latest note. */
  readonly note?: string | undefined;
  readonly detail?: string | undefined;
  /** While doing: "Ana started 5 min ago". */
  readonly started?: string | undefined;
  /** When done: "Dec 12". */
  readonly doneOn?: string | undefined;
  readonly pull?: { readonly label: string; readonly url: string } | undefined;
}

export interface SpaceSectionEntry {
  readonly text: string;
  readonly detail?: string | undefined;
  readonly file?: { readonly path: string; readonly openable: boolean } | undefined;
}

export interface SpaceSection {
  readonly key: string;
  readonly label: string;
  readonly entries: readonly SpaceSectionEntry[];
}

export interface SpaceDecision {
  readonly id: string;
  readonly text: string;
  /** "Ana, today". */
  readonly by?: string | undefined;
}

export interface SpaceStateView {
  /** Default "started": no stage line, no goal. */
  readonly stage?: SpaceStage | undefined;
  /** Shown before the space starts: "Waiting for you", "Writing". */
  readonly stageWord?: string | undefined;
  /** Shown beside the stage word: "Version 2 · 6 steps". */
  readonly stageLine?: string | undefined;
  readonly title: string;
  readonly summary: string;
  readonly goal?: string | undefined;
  readonly facts: readonly string[];
  readonly decisions: readonly SpaceDecision[];
  readonly status?: SpaceStatus | undefined;
  /** Under the status: "Updated 3 min ago · Ana", or a warning such as "Claude went quiet 20 min ago". */
  readonly statusNote?: { readonly text: string; readonly warn: boolean } | undefined;
  /** The kind's sections in order; when any has entries they replace the steps. */
  readonly sections: readonly SpaceSection[];
  readonly steps: readonly SpaceStep[];
  /** Shown when there are no steps. */
  readonly noSteps: string;
}

export type SpacePresence =
  | { readonly kind: "online" }
  | { readonly kind: "quiet"; readonly since: number }
  | { readonly kind: "offline" };

export interface SpaceAgent {
  readonly id: string;
  readonly name: string;
  readonly computer?: string | undefined;
  readonly presence: SpacePresence;
  /** The title of the step this agent is doing. */
  readonly step?: string | undefined;
  readonly mark?: ReactNode | undefined;
}

export interface SpacePerson {
  readonly id: string;
  /** "You" for the viewer. */
  readonly name: string;
  readonly me: boolean;
  readonly agents: readonly SpaceAgent[];
}
