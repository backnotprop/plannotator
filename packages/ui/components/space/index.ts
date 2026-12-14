export { SpaceState } from "./SpaceState";
export { SpacePeople, agentLine, initials, peopleOrder } from "./SpacePeople";
export { spacePopups } from "./lazyPopups";
export { SpaceText } from "./SpaceText";
export { SpaceTabs, spaceTabPanelProps, type SpaceTab } from "./SpaceTabs";
export {
  SpaceThread,
  type SpaceAttachment,
  type SpaceComposer,
  type SpaceInline,
  type SpaceThreadDecision,
  type SpaceThreadFilter,
  type SpaceThreadGroup,
  type SpaceThreadPart,
  type SpaceThreadQuestion,
} from "./SpaceThread";
export {
  SpaceOverview,
  SpaceFileCard,
  type SpaceArtifact,
  type SpaceArtifactFace,
  type SpaceFile,
  type SpaceFileLive,
  type SpaceLink,
  type SpaceLinkActions,
  type SpaceLinkAdd,
  type SpaceLinkProvider,
  type SpaceOverviewView,
} from "./SpaceOverview";
export { KindIcon, kindTone, type KindTone, type SpaceFileKind, type SpaceKind } from "./marks";
export { SpaceFileIcon, SpacePlanIcon, SpaceThreadIcon } from "./fileMarks";
export { SpaceLiveIcon, SpaceLiveName, spaceLiveEffects } from "./live";
export { defaultSpaceLabels, spaceLabels, type SpaceLabels, type SpaceLabelsInput } from "./labels";
export type {
  SpaceAgent,
  SpaceDecision,
  SpacePerson,
  SpacePresence,
  SpaceSection,
  SpaceSectionEntry,
  SpaceStage,
  SpaceStateView,
  SpaceStatus,
  SpaceStep,
  SpaceStepStatus,
  SpaceTone,
} from "./types";
