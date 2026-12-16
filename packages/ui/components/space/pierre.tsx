// Draws a Pierre icon (@pierre/icons 2.0.0-beta.6, Apache-2.0) from its element data, copied as Spaces renders it:
// this package does not depend on @pierre/icons (see blocks/questionIcons.tsx). The data lives in pierreKinds.ts and
// pierreIcons.ts, one export per icon named as Pierre's without "Icon", plus the size, so a bundle keeps only what it draws.
import { createElement, type ReactNode } from "react";

export { Arrows12, ArrowsContract12, CircleCheck16, Comment16 } from "./pierreIcons";

export type El = readonly [string, Readonly<Record<string, string>>, (readonly El[])?];

export interface PierreIcon {
  readonly size: number;
  readonly viewBox: string;
  readonly fill: string;
  readonly overflow: boolean;
  readonly els: readonly El[];
}

const draw = (els: readonly El[]): ReactNode[] =>
  els.map(([tag, attrs, children], index) => createElement(tag, { key: index, ...attrs }, children === undefined ? undefined : draw(children)));

export const Pierre = ({ icon, className }: { icon: PierreIcon; className?: string | undefined }) => {

  return (
    <svg
      viewBox={icon.viewBox}
      width={icon.size}
      height={icon.size}
      fill={icon.fill}
      aria-hidden
      className={className}
      style={icon.overflow ? { overflow: "visible" } : undefined}
    >
      {draw(icon.els)}
    </svg>
  );
};
