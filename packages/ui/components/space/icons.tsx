// Pierre icons (@pierre/icons 2.0.0-beta.6, Apache-2.0; beta outline variants, and IconInProgress), paths copied as they are:
// this package does not depend on @pierre/icons (see blocks/questionIcons.tsx).
import type { ReactNode } from "react";
import type { SpaceStage, SpaceStepStatus } from "./types";

const RING =
  "M14.75 8C14.75 4.27208 11.7279 1.25 8 1.25C4.27208 1.25 1.25 4.27208 1.25 8C1.25 11.7279 4.27208 14.75 8 14.75V16C3.58172 16 0 12.4183 0 8C0 3.58172 3.58172 0 8 0C12.4183 0 16 3.58172 16 8C16 12.4183 12.4183 16 8 16V14.75C11.7279 14.75 14.75 11.7279 14.75 8Z";

const MARKS = {
  check:
    "M11.0225 5.09668C11.2451 4.83303 11.6396 4.79984 11.9033 5.02247C12.167 5.24514 12.2002 5.6396 11.9775 5.90332L7.33496 11.4033C7.22007 11.5394 7.05207 11.6201 6.87402 11.625C6.69608 11.6298 6.52446 11.5582 6.40234 11.4287L4.04492 8.92872C3.80831 8.67756 3.82021 8.28166 4.07129 8.04493C4.32245 7.80832 4.71834 7.82021 4.95508 8.07129L6.83105 10.0615L11.0225 5.09668Z",
  minus:
    "M11 7.375C11.3452 7.375 11.625 7.65482 11.625 8C11.625 8.34518 11.3452 8.625 11 8.625H5C4.65482 8.625 4.375 8.34518 4.375 8C4.375 7.65482 4.65482 7.375 5 7.375H11Z",
  slash:
    "M10.5576 4.55757C10.8017 4.31349 11.1983 4.31349 11.4424 4.55757C11.6865 4.80165 11.6865 5.19826 11.4424 5.44234L5.4424 11.4423C5.19832 11.6864 4.80171 11.6864 4.55763 11.4423C4.31355 11.1983 4.31355 10.8016 4.55763 10.5576L10.5576 4.55757Z",
  bang: "M7.25 4.75L7.47064 8.50086C7.48713 8.78115 7.71923 9 8 9C8.28077 9 8.51287 8.78115 8.52936 8.50086L8.75 4.75C8.75 4.33579 8.41421 4 8 4C7.58579 4 7.25 4.33579 7.25 4.75Z",
} as const;

const IN_PROGRESS = [
  "M13.25 8a5.25 5.25 0 0 1-4.75 5.227.466.466 0 0 1-.5-.477v-9.5c0-.276.224-.502.5-.477.591.056 1.154.21 1.672.446a5.26 5.26 0 0 1 2.876 3.333c.131.46.202.946.202 1.448",
  "M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0M1.5 8a6.5 6.5 0 1 1 13 0 6.5 6.5 0 0 1-13 0",
];

const Svg = ({ tone, children }: { tone: string; children: ReactNode }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden className="pn-space-icon" data-tone={tone}>
    {children}
  </svg>
);

const Ringed = ({ tone, mark }: { tone: string; mark?: keyof typeof MARKS }) => (
  <Svg tone={tone}>
    <path d={RING} fill="currentColor" />
    {mark !== undefined && <path d={MARKS[mark]} fill="currentColor" />}
    {mark === "bang" && <circle cx="8" cy="11" r="1" fill="currentColor" />}
  </Svg>
);

const InProgress = ({ tone }: { tone: string }) => (
  <Svg tone={tone}>
    {IN_PROGRESS.map((d) => (
      <path key={d.length} d={d} fill="currentColor" />
    ))}
  </Svg>
);

const Outlined = ({ tone, children }: { tone: string; children?: ReactNode }) => (
  <Svg tone={tone}>
    <circle cx="8" cy="8" r="7.375" stroke="currentColor" strokeWidth="1.25" />
    {children}
  </Svg>
);

export const StepIcon = ({ status }: { status: SpaceStepStatus }) => {
  switch (status) {
    case "done":
      return <Ringed tone="good" mark="check" />;
    case "doing":
      return <InProgress tone="text" />;
    case "needs_you":
      return (
        <Outlined tone="risk">
          <path d="M6.5 5.5V10.5M9.5 5.5V10.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        </Outlined>
      );
    case "blocked":
      return <Ringed tone="blocked" mark="minus" />;
    case "dropped":
      return <Ringed tone="faint" mark="slash" />;
    case "todo":
      return <Ringed tone="faint" />;
  }
};

export const StageIcon = ({ stage }: { stage: SpaceStage }) => {
  switch (stage) {
    case "writing":
    case "sent_back":
      return (
        <Outlined tone="accent">
          <circle cx="8" cy="8" r="3" fill="currentColor" />
        </Outlined>
      );
    case "waiting":
      return <Ringed tone="risk" mark="bang" />;
    case "started":
      return <InProgress tone="icon" />;
    case "done":
      return <Ringed tone="icon" mark="check" />;
  }
};

export const Chevron = ({ open }: { open: boolean }) => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    aria-hidden
    className="pn-space-chevron"
    data-open={open ? "" : undefined}
  >
    <path
      d="M8.64645 4.14645C8.84171 3.95118 9.15822 3.95118 9.35348 4.14645C9.54874 4.34171 9.54874 4.65822 9.35348 4.85348L6.35348 7.85348C6.15822 8.04874 5.84171 8.04874 5.64645 7.85348L2.64645 4.85348C2.45118 4.65822 2.45118 4.34171 2.64645 4.14645C2.84171 3.95118 3.15822 3.95118 3.35348 4.14645L5.99996 6.79293L8.64645 4.14645Z"
      fill="currentColor"
    />
  </svg>
);
