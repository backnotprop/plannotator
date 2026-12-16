/**
 * The marks of the outside tools a super thread watches (Super threads, packages/inbox/super/): each tool's own logo
 * in its own shape and colours, drawn here as path data (no image files), the way AgentIcons.tsx draws the agents'.
 *
 * GitHub and Sentry are one-colour marks: their brand ink in light, white in dark (the `ib-src-ink` rule in
 * packages/inbox/super/super.css, as Grok's body is themed). The others keep their brand colours in both themes.
 * Shapes follow each vendor's published mark (GitHub's Octocat mark, GitLab's tanuki, Sentry's glyph, Linear's mark,
 * Slack's hash, Gmail's M, Jira's mark), as Simple Icons (CC0) and the vendors' brand pages draw them.
 */
import { useId, type ReactNode } from 'react';

/** Every source with a mark, in the order a picker offers them (GitHub first: the one Step 1 watches). */
export const SOURCE_MARK_IDS = ['github', 'gitlab', 'sentry', 'linear', 'slack', 'gmail', 'jira'] as const;
export type SourceMarkId = (typeof SOURCE_MARK_IDS)[number];

/** Each source's own name, for a label or a picker. */
export const SOURCE_NAMES: Record<SourceMarkId, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  sentry: 'Sentry',
  linear: 'Linear',
  slack: 'Slack',
  gmail: 'Gmail',
  jira: 'Jira',
};

export const isSourceMarkId = (value: string | null | undefined): value is SourceMarkId => !!value && (SOURCE_MARK_IDS as readonly string[]).includes(value);

const GITHUB =
  'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';
const SENTRY =
  'M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z';
const LINEAR =
  'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z';
// Slack's hash, one colour per corner: red, blue, green, yellow.
const SLACK: readonly (readonly [string, string])[] = [
  ['#E01E5A', 'M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z'],
  ['#36C5F0', 'M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z'],
  ['#2EB67D', 'M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z'],
  ['#ECB22E', 'M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z'],
];
// Gmail's M: the blue and green sides, the red fold, the yellow and dark red corners.
const GMAIL: readonly (readonly [string, string])[] = [
  ['#4285F4', 'M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6'],
  ['#34A853', 'M120 108h14c3.32 0 6-2.69 6-6V59l-20 15'],
  ['#FBBC04', 'M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2'],
  ['#EA4335', 'M72 74V48l24 18 24-18v26L96 92'],
  ['#C5221F', 'M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2'],
];
// GitLab's tanuki: the red face, the orange cheeks, the yellow chin.
const GITLAB: readonly (readonly [string, string])[] = [
  ['#E24329', 'M282.83 170.73l-.27-.69-26.14-68.22a6.81 6.81 0 0 0-2.69-3.24 7 7 0 0 0-8 .43 7 7 0 0 0-2.32 3.52l-17.65 54h-71.47l-17.65-54a6.86 6.86 0 0 0-2.32-3.53 7 7 0 0 0-8-.43 6.87 6.87 0 0 0-2.69 3.24L97.44 170l-.26.69a48.54 48.54 0 0 0 16.1 56.1l.09.07.24.17 39.82 29.82 19.7 14.91 12 9.06a8.07 8.07 0 0 0 9.76 0l12-9.06 19.7-14.91 40.06-30 .1-.08a48.56 48.56 0 0 0 16.08-56.05Z'],
  ['#FC6D26', 'M282.83 170.73l-.27-.69a88.3 88.3 0 0 0-35.15 15.8L190 229.25c19.55 14.79 36.57 27.64 36.57 27.64l40.06-30 .1-.08a48.56 48.56 0 0 0 16.1-56.08Z'],
  ['#FCA326', 'M153.43 256.89l19.7 14.91 12 9.06a8.07 8.07 0 0 0 9.76 0l12-9.06 19.7-14.91S209.55 244 190 229.25c-19.55 14.75-36.57 27.64-36.57 27.64Z'],
  ['#FC6D26', 'M132.58 185.84A88.19 88.19 0 0 0 97.44 170l-.26.69a48.54 48.54 0 0 0 16.1 56.1l.09.07.24.17 39.82 29.82s17-12.85 36.57-27.64Z'],
];
// Jira's mark: three folded tiles, the top one in Jira blue, the lower two shaded into the fold.
const JIRA_TOP = 'M23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z';
const JIRA_MID = 'M17.294 5.757H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001Z';
const JIRA_LOW = 'M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005Z';

type SvgProps = { size?: number; className?: string };
const dims = (size?: number) => (size ? { width: size, height: size } : {});

function Paths({ id, viewBox, parts, size, className }: SvgProps & { id: SourceMarkId; viewBox: string; parts: readonly (readonly [string, string])[] }) {
  return (
    <svg viewBox={viewBox} {...dims(size)} className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark={id}>
      {parts.map(([fill, d], i) => (
        <path key={i} d={d} fill={fill} />
      ))}
    </svg>
  );
}

function Ink({ id, d, color, size, className }: SvgProps & { id: SourceMarkId; d: string; color: string }) {
  return (
    <svg viewBox="0 0 24 24" {...dims(size)} className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark={id}>
      <path className="ib-src-ink" d={d} fill={color} />
    </svg>
  );
}

function JiraMark({ size, className }: SvgProps) {
  const id = `jira-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg viewBox="0 0 24 24" {...dims(size)} className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="jira">
      <defs>
        <linearGradient id={id} x1="0.98" y1="0.03" x2="0.58" y2="0.43">
          <stop offset="0.18" stopColor="#0052CC" />
          <stop offset="1" stopColor="#2684FF" />
        </linearGradient>
      </defs>
      <path d={JIRA_TOP} fill="#2684FF" />
      <path d={JIRA_MID} fill={`url(#${id})`} />
      <path d={JIRA_LOW} fill={`url(#${id})`} />
    </svg>
  );
}

/** A source's own mark, or null for a source without one (the caller draws its neutral mark). */
export function sourceMark(source: string | null | undefined, props: SvgProps = {}): ReactNode | null {
  if (!isSourceMarkId(source)) return null;
  switch (source) {
    case 'github':
      return <Ink id="github" d={GITHUB} color="#181717" {...props} />;
    case 'sentry':
      return <Ink id="sentry" d={SENTRY} color="#362D59" {...props} />;
    case 'linear':
      return (
        <svg viewBox="0 0 24 24" {...dims(props.size)} className={props.className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="linear">
          <path d={LINEAR} fill="#5E6AD2" />
        </svg>
      );
    case 'slack':
      return <Paths id="slack" viewBox="0 0 24 24" parts={SLACK} {...props} />;
    case 'gmail':
      return <Paths id="gmail" viewBox="52 42 88 66" parts={GMAIL} {...props} />;
    case 'gitlab':
      return <Paths id="gitlab" viewBox="94 94 192 192" parts={GITLAB} {...props} />;
    case 'jira':
      return <JiraMark {...props} />;
  }
}
