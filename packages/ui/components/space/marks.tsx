import type { CSSProperties } from "react";
import { Pierre, type PierreIcon } from "./pierre";
import {
  BookOpen12,
  BookOpen16,
  CommentCheck12,
  CommentCheck16,
  FileRichText12,
  FileRichText16,
  ListCheck12,
  ListCheck16,
  MagnifyingGlassCode12,
  MagnifyingGlassCode16,
  SquirclePencil12,
  SquirclePencil16,
} from "./pierreKinds";

export type SpaceKind = "plan" | "investigation" | "research" | "design" | "draft" | "review";

export type SpaceFileKind = "markdown" | "html" | "image" | "video" | "pdf" | "code" | "other";

export type Sized = Readonly<Record<12 | 16, PierreIcon>>;

const kindIcons = {
  plan: { 12: ListCheck12, 16: ListCheck16 },
  investigation: { 12: MagnifyingGlassCode12, 16: MagnifyingGlassCode16 },
  research: { 12: BookOpen12, 16: BookOpen16 },
  design: { 12: SquirclePencil12, 16: SquirclePencil16 },
  draft: { 12: FileRichText12, 16: FileRichText16 },
  review: { 12: CommentCheck12, 16: CommentCheck16 },
} satisfies Record<SpaceKind, Sized>;

export type KindTone = "icon" | "risk" | "accent" | "done";

/** The tone of a space's kind mark in a list: done fades, waiting on you is amber, an agent writing is the accent. */
export const kindTone = ({
  stage,
  needsYou,
  agents,
}: {
  stage: "writing" | "waiting" | "sent_back" | "started" | "done";
  needsYou: boolean;
  /** Agents on the space. */
  agents: number;
}): KindTone =>
  stage === "done"
    ? "done"
    : needsYou
      ? "risk"
      : stage === "sent_back" || (stage === "writing" && agents > 0)
        ? "accent"
        : "icon";

/** A space's mark: its kind's icon. `color` (any CSS colour) wins over `tone`. */
export const KindIcon = ({
  kind,
  tone = "icon",
  color,
  size = 16,
}: {
  kind: SpaceKind;
  tone?: KindTone | undefined;
  color?: string | undefined;
  size?: 12 | 16 | undefined;
}) => (
  <span className="pn-space-mark" data-tone={tone} style={color === undefined ? undefined : ({ color } as CSSProperties)}>
    <Pierre icon={kindIcons[kind][size]} />
  </span>
);
