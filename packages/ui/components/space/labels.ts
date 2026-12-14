import type { SpaceStepStatus } from "./types";

/** Every word the space panel draws itself; a host passes its own through `labels`. */
export interface SpaceLabels {
  readonly keyDecisions: string;
  readonly progress: string;
  readonly goal: string;
  readonly untitled: string;
  /** Read out for each step's icon; needs_you and blocked are also shown before the step's note. */
  readonly stepStatus: Readonly<Record<SpaceStepStatus, string>>;
  readonly dropped: (count: number) => string;
  readonly andMore: (first: string, more: number) => string;
  readonly people: string;
  readonly morePeople: (count: number) => string;
  readonly online: string;
  readonly offline: string;
  readonly workingOn: (step: string) => string;
  readonly quietFor: (minutes: number) => string;
}

export const defaultSpaceLabels: SpaceLabels = {
  keyDecisions: "Key decisions",
  progress: "Progress",
  goal: "Goal:",
  untitled: "Untitled",
  stepStatus: {
    todo: "To do",
    doing: "Doing",
    done: "Done",
    needs_you: "Needs you",
    blocked: "Blocked",
    dropped: "Dropped",
  },
  dropped: (count) => `${String(count)} dropped`,
  andMore: (first, more) => `${first}, and ${String(more)} more`,
  people: "People and their agents",
  morePeople: (count) => `${String(count)} more people`,
  online: "Online",
  offline: "Offline",
  workingOn: (step) => `Working on ${step}`,
  quietFor: (minutes) =>
    minutes < 60 ? `Quiet for ${String(minutes)} min` : `Quiet for ${String(Math.floor(minutes / 60))} h`,
};

export type SpaceLabelsInput = Partial<Omit<SpaceLabels, "stepStatus">> & {
  readonly stepStatus?: Partial<Record<SpaceStepStatus, string>> | undefined;
};

const defined = <T extends object>(values: T | undefined) =>
  Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => value !== undefined)) as Partial<T>;

export const spaceLabels = (labels: SpaceLabelsInput | undefined): SpaceLabels =>
  labels === undefined
    ? defaultSpaceLabels
    : {
        ...defaultSpaceLabels,
        ...defined(labels),
        stepStatus: { ...defaultSpaceLabels.stepStatus, ...defined(labels.stepStatus) },
      };
