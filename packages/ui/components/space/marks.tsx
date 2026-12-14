import type { CSSProperties } from "react";
import { Pierre, type PierreName } from "./pierre";

export type SpaceKind = "plan" | "investigation" | "research" | "design" | "draft" | "review";

export type SpaceFileKind = "markdown" | "html" | "image" | "video" | "pdf" | "code" | "other";

const kindIcons = {
  plan: "ListCheck",
  investigation: "MagnifyingGlassCode",
  research: "BookOpen",
  design: "SquirclePencil",
  draft: "FileRichText",
  review: "CommentCheck",
} as const satisfies Record<SpaceKind, string>;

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
    <Pierre name={`${kindIcons[kind]}${String(size)}` as PierreName} />
  </span>
);

/** "plan" or "plans" as a word in the file name: passkeys-plan.md, not explanation.md. */
const isPlanDoc = (path: string) => /(^|[^a-z0-9])plans?([^a-z0-9]|$)/iu.test(path.split("/").at(-1) ?? path);

const fileIcon = (path: string, kind: SpaceFileKind) =>
  kind === "markdown" && isPlanDoc(path)
    ? "Book"
    : kind === "image"
      ? "FileImage"
      : kind === "html" || kind === "code"
        ? "FileCode"
        : kind === "markdown"
          ? "FileText"
          : "File";

export const SpaceFileIcon = ({ path, kind, size }: { path: string; kind: SpaceFileKind; size: 12 | 16 }) => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre name={`${fileIcon(path, kind)}${String(size)}` as PierreName} />
  </span>
);

export const SpaceThreadIcon = () => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre name="Comment12" />
  </span>
);

export const SpacePlanIcon = () => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre name="Book12" />
  </span>
);
