import type { SpaceFileKind } from "./marks";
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
  readonly closeTab: (tab: string) => string;
  /** Read after a tab's name while an agent works on its document. */
  readonly liveTab: string;
  readonly thread: string;
  readonly decisions: string;
  /** "1 question for you": a list draws as separate runs of text. */
  readonly questions: (count: number, forYou: boolean) => string | readonly string[];
  /** Between the questions and "10 new". */
  readonly separator: string;
  readonly decisionCount: (count: number, today: number) => string | readonly string[];
  readonly keyFiles: string;
  readonly artifacts: string;
  readonly links: string;
  readonly showAll: (count: number) => string;
  readonly openComments: (count: number) => string;
  /** The word on an artifact with no picture. */
  readonly fileKinds: Readonly<Record<SpaceFileKind, string>>;
  readonly linkMenu: (link: string) => string;
  readonly copyLink: string;
  readonly removeLink: string;
  /** Adding or removing a link failed with no reason given. */
  readonly linkFailed: string;
  readonly addLink: string;
  readonly addLinkHelp: string;
  readonly all: string;
  readonly questionsFilter: string;
  readonly noQuestions: string;
  readonly nothingYet: string;
  readonly noDecisions: string;
  readonly turnedDown: (option: string) => string;
  readonly loadingEarlier: string;
  /** The line above the first item the reader has not seen. */
  readonly newMarker: string;
  readonly writeToEveryone: string;
  readonly send: string;
  readonly question: string;
  readonly questionForYou: string;
  /** The name of the All / Questions / Decisions choice. */
  readonly threadFilter: string;
  /** A send that failed without saying why. */
  readonly notSent: string;
  readonly earlierFailed: string;
  readonly tryAgain: string;
  /** After the asker's pick among a question's choices. */
  readonly recommended: string;
  /** A video attachment's name, read out. */
  readonly videoAttachment: (name: string) => string;
}

const count = new Intl.NumberFormat();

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
  closeTab: (tab) => `Close ${tab}`,
  liveTab: "an agent is working on it",
  thread: "Thread",
  decisions: "Decisions",
  questions: (n, forYou) => {
    const asked = `${count.format(n)} ${n === 1 ? "question" : "questions"}`;

    return forYou ? [asked, " for you"] : asked;
  },
  separator: "· ",
  decisionCount: (n, today) => (today > 0 ? [count.format(n), ` · ${count.format(today)} new today`] : count.format(n)),
  keyFiles: "Key files",
  artifacts: "Artifacts",
  links: "Links",
  showAll: (n) => `Show all ${String(n)}`,
  openComments: (n) => `${String(n)} open ${n === 1 ? "comment" : "comments"}`,
  fileKinds: { markdown: "Markdown", html: "HTML", code: "Code", image: "Image", video: "Video", pdf: "PDF", other: "File" },
  linkMenu: (link) => `More for ${link}`,
  copyLink: "Copy link",
  removeLink: "Remove link",
  linkFailed: "That didn’t work. Try again.",
  addLink: "Add link",
  addLinkHelp: "Add a link to a pull request, issue or ticket",
  all: "All",
  questionsFilter: "Questions",
  noQuestions: "No questions yet.",
  nothingYet: "Nothing here yet.",
  noDecisions: "No key decisions yet.",
  turnedDown: (option) => `Turned down: ${option}`,
  loadingEarlier: "Loading earlier messages",
  newMarker: "New",
  writeToEveryone: "Write to everyone on this plan",
  send: "Send",
  question: "Question",
  questionForYou: "Question for you",
  threadFilter: "Show",
  notSent: "Not sent. Try again.",
  earlierFailed: "Couldn't load earlier messages.",
  tryAgain: "Try again",
  recommended: "(recommended)",
  videoAttachment: (name) => `${name}, video`,
};

export type SpaceLabelsInput = Partial<Omit<SpaceLabels, "stepStatus" | "fileKinds">> & {
  readonly stepStatus?: Partial<Record<SpaceStepStatus, string>> | undefined;
  readonly fileKinds?: Partial<Record<SpaceFileKind, string>> | undefined;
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
        fileKinds: { ...defaultSpaceLabels.fileKinds, ...defined(labels.fileKinds) },
      };
