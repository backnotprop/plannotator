/**
 * The glyphs a project's icon may be (Set icon…, components/ProjectIconDialog.tsx): Pierre icons (`@pierre/icons`
 * 0.9.0, Apache-2.0, already the Inbox's), each drawn on one of the letter marks' eight colours (letterMarks.tsx).
 * The name is what the Inbox keeps (`look.glyph`, packages/server/inbox-project-pictures.ts), so a name is never
 * renamed: a name not here (dropped, or offered by a newer Inbox) draws the project's letters on its colour.
 */
import type { ComponentType } from 'react';
import {
  IconBolt,
  IconBook,
  IconBox,
  IconBraces,
  IconBranch,
  IconBrush,
  IconBug,
  IconBuilding,
  IconBulb,
  IconCalendar,
  IconCode,
  IconConvo,
  IconCreditCard,
  IconCrown,
  IconDesktop,
  IconEnvelope,
  IconFire,
  IconFlag,
  IconFolder,
  IconGear,
  IconGlobe,
  IconHeart,
  IconHome,
  IconInbox,
  IconKey,
  IconLaptop,
  IconLaurel,
  IconLayers,
  IconLifeRaft,
  IconLineGraph,
  IconLock,
  IconMap,
  IconMedal,
  IconMicrophone,
  IconMoon,
  IconPeople,
  IconPhone,
  IconPin,
  IconServer,
  IconShield,
  IconSignpost,
  IconSparkle,
  IconStamp,
  IconStar,
  IconSun,
  IconTag,
  IconTerminal,
  IconWrench,
} from '@pierre/icons';

export type GlyphArt = ComponentType<{ size?: number | '1em'; className?: string; 'aria-hidden'?: boolean }>;

export interface ProjectGlyph {
  /** What the Inbox keeps. */
  name: string;
  /** Its name for a screen reader and the tooltip. */
  label: string;
  Art: GlyphArt;
}

// 48 glyphs that can stand for a project, in the picker's order (six rows of eight).
export const PROJECT_GLYPHS: readonly ProjectGlyph[] = [
  { name: 'life-raft', label: 'Life raft', Art: IconLifeRaft },
  { name: 'server', label: 'Server', Art: IconServer },
  { name: 'book', label: 'Book', Art: IconBook },
  { name: 'credit-card', label: 'Credit card', Art: IconCreditCard },
  { name: 'globe', label: 'Globe', Art: IconGlobe },
  { name: 'bug', label: 'Bug', Art: IconBug },
  { name: 'bolt', label: 'Bolt', Art: IconBolt },
  { name: 'box', label: 'Box', Art: IconBox },
  { name: 'code', label: 'Code', Art: IconCode },
  { name: 'shield', label: 'Shield', Art: IconShield },
  { name: 'sparkle', label: 'Sparkle', Art: IconSparkle },
  { name: 'map', label: 'Map', Art: IconMap },
  { name: 'building', label: 'Building', Art: IconBuilding },
  { name: 'fire', label: 'Fire', Art: IconFire },
  { name: 'key', label: 'Key', Art: IconKey },
  { name: 'bulb', label: 'Bulb', Art: IconBulb },
  { name: 'heart', label: 'Heart', Art: IconHeart },
  { name: 'star', label: 'Star', Art: IconStar },
  { name: 'laptop', label: 'Laptop', Art: IconLaptop },
  { name: 'layers', label: 'Layers', Art: IconLayers },
  { name: 'signpost', label: 'Signpost', Art: IconSignpost },
  { name: 'crown', label: 'Crown', Art: IconCrown },
  { name: 'line-graph', label: 'Graph', Art: IconLineGraph },
  { name: 'inbox', label: 'Inbox', Art: IconInbox },
  { name: 'terminal', label: 'Terminal', Art: IconTerminal },
  { name: 'braces', label: 'Braces', Art: IconBraces },
  { name: 'branch', label: 'Branch', Art: IconBranch },
  { name: 'brush', label: 'Brush', Art: IconBrush },
  { name: 'calendar', label: 'Calendar', Art: IconCalendar },
  { name: 'convo', label: 'Chat', Art: IconConvo },
  { name: 'desktop', label: 'Desktop', Art: IconDesktop },
  { name: 'envelope', label: 'Envelope', Art: IconEnvelope },
  { name: 'flag', label: 'Flag', Art: IconFlag },
  { name: 'folder', label: 'Folder', Art: IconFolder },
  { name: 'gear', label: 'Gear', Art: IconGear },
  { name: 'home', label: 'Home', Art: IconHome },
  { name: 'lock', label: 'Lock', Art: IconLock },
  { name: 'laurel', label: 'Laurel', Art: IconLaurel },
  { name: 'medal', label: 'Medal', Art: IconMedal },
  { name: 'microphone', label: 'Microphone', Art: IconMicrophone },
  { name: 'moon', label: 'Moon', Art: IconMoon },
  { name: 'sun', label: 'Sun', Art: IconSun },
  { name: 'wrench', label: 'Wrench', Art: IconWrench },
  { name: 'people', label: 'People', Art: IconPeople },
  { name: 'phone', label: 'Phone', Art: IconPhone },
  { name: 'pin', label: 'Pin', Art: IconPin },
  { name: 'stamp', label: 'Stamp', Art: IconStamp },
  { name: 'tag', label: 'Tag', Art: IconTag },
];

const BY_NAME = new Map(PROJECT_GLYPHS.map((glyph) => [glyph.name, glyph]));

/** A kept glyph's art, or null: none kept, or a name this Inbox does not offer (the letters are drawn instead). */
export function glyphOf(name: string | null | undefined): ProjectGlyph | null {
  return (name && BY_NAME.get(name)) || null;
}
