import { Pierre } from "./pierre";
import {
  Book12,
  Book16,
  Comment12,
  File12,
  File16,
  FileCode12,
  FileCode16,
  FileImage12,
  FileImage16,
  FileText12,
  FileText16,
} from "./pierreIcons";
import type { SpaceFileKind, Sized } from "./marks";

/** "plan" or "plans" as a word in the file name: passkeys-plan.md, not explanation.md. */
const isPlanDoc = (path: string) => /(^|[^a-z0-9])plans?([^a-z0-9]|$)/iu.test(path.split("/").at(-1) ?? path);

const fileIcon = (path: string, kind: SpaceFileKind): Sized =>
  kind === "markdown" && isPlanDoc(path)
    ? { 12: Book12, 16: Book16 }
    : kind === "image"
      ? { 12: FileImage12, 16: FileImage16 }
      : kind === "html" || kind === "code"
        ? { 12: FileCode12, 16: FileCode16 }
        : kind === "markdown"
          ? { 12: FileText12, 16: FileText16 }
          : { 12: File12, 16: File16 };

export const SpaceFileIcon = ({ path, kind, size }: { path: string; kind: SpaceFileKind; size: 12 | 16 }) => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre icon={fileIcon(path, kind)[size]} />
  </span>
);

export const SpaceThreadIcon = () => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre icon={Comment12} />
  </span>
);

export const SpacePlanIcon = () => (
  <span className="pn-space-mark" data-tone="icon">
    <Pierre icon={Book12} />
  </span>
);
