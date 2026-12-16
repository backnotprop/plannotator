/**
 * The window's icons: Heroicons outline paths (the set Plannotator draws
 * with), as the design of record uses them, and the agent marks from
 * @plannotator/ui.
 */

import type React from 'react';
import { CHATGPT_DOT_FACE_PATH, ClaudeIcon, DEVIN_D_PATH, ClineIcon, CodexIcon, CursorIcon, GrokBotIcon, HermesAgentIcon, MuseIcon, OpenCodeIcon, PiIcon, T3Icon, VibeIcon } from '../icons/AgentIcons';
import { ANTIGRAVITY_MARK_DATA_URI } from '../icons/antigravityMark';
import { OPENCLAW_MARK_DATA_URI } from '../icons/openclawMark';
import { OH_MY_PI_MARK_DATA_URI } from '../icons/ohMyPiMark';
import type { InboxAuthor } from '@plannotator/core/inbox-types';
import { inboxMarkHost } from '@plannotator/core/agents';

const PATHS = {
  inbox:
    'M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z',
  // Super threads (the sidebar group; the owner's pick, 2026-12-08): the Inbox tray with its top off and a small bolt
  // above it, an event landing in the Inbox. The tray is `inbox`'s own lip, walls and floor, so the two read as a family.
  superThreads:
    'M14.1 1.6 9.2 5.75h5.6L9.9 9.9M2.25 10.5V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V10.5M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859',
  gauge: 'M4 18a10 10 0 1 1 16 0 M12 14l5-6 M4 18h16',
  settings:
    'M10.5 6h9.75M10.5 6a1.5 1.5 0 1 1-3 0m3 0a1.5 1.5 0 1 0-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-9.75 0h9.75',
  // Light and dark (Heroicons outline): sun, moon, and computer-desktop for "Match system".
  sun: 'M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z',
  moon: 'M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z',
  system:
    'M9 17.25v1.007a3 3 0 0 1-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0 1 15 18.257V17.25m6-12V15a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 15V5.25m18 0A2.25 2.25 0 0 0 18.75 3H5.25A2.25 2.25 0 0 0 3 5.25m18 0V12a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 12V5.25',
  chevR: 'm8.25 4.5 7.5 7.5-7.5 7.5',
  // Settings → Prompts (Heroicons outline chat-bubble-bottom-center-text).
  prompt:
    'M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 0 1 .865-.501 48.172 48.172 0 0 0 3.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z',
  chevD: 'm19.5 8.25-7.5 7.5-7.5-7.5',
  chevU: 'm4.5 15.75 7.5-7.5 7.5 7.5',
  clip: 'm18.375 12.739-7.693 7.693a4.5 4.5 0 0 1-6.364-6.364l10.94-10.94A3 3 0 1 1 19.5 7.372L8.552 18.32m.009-.01-.01.01m5.699-9.941-7.81 7.81a1.5 1.5 0 0 0 2.112 2.13',
  doc: 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z',
  x: 'M6 18 18 6M6 6l12 12',
  mic: 'M12 18.75a6 6 0 0 0 6-6v-1.5m-6 7.5a6 6 0 0 1-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 0 1-3-3V4.5a3 3 0 1 1 6 0v8.25a3 3 0 0 1-3 3Z',
  stop: 'M5.25 7.5A2.25 2.25 0 0 1 7.5 5.25h9a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25h-9a2.25 2.25 0 0 1-2.25-2.25v-9Z',
  archive:
    'm20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z',
  reply: 'M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3',
  compose:
    'm16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10',
  send: 'M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5',
  code: 'M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5',
  diagram:
    'M2.25 7.125C2.25 6.504 2.754 6 3.375 6h6c.621 0 1.125.504 1.125 1.125v3.75c0 .621-.504 1.125-1.125 1.125h-6a1.125 1.125 0 0 1-1.125-1.125v-3.75ZM14.25 8.625c0-.621.504-1.125 1.125-1.125h5.25c.621 0 1.125.504 1.125 1.125v8.25c0 .621-.504 1.125-1.125 1.125h-5.25a1.125 1.125 0 0 1-1.125-1.125v-8.25ZM3.75 16.125c0-.621.504-1.125 1.125-1.125h5.25c.621 0 1.125.504 1.125 1.125v2.25c0 .621-.504 1.125-1.125 1.125h-5.25a1.125 1.125 0 0 1-1.125-1.125v-2.25Z',
  restart:
    'M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99',
  dots: 'M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z',
  // The Artifacts mark: Workspaces' ArtifactShapeTrioIcon (apps/web/src/components/icons/ArtifactShapeTrioIcon.tsx,
  // "The Artifacts navigation mark", 2026-08-19): a circle, a rounded square and a triangle, its geometry kept
  // as one path and drawn at the Inbox's stroke (approval "inbox-thread-artifacts").
  artifacts:
    'M15.625 5.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM5.5 12H9a1.75 1.75 0 0 1 1.75 1.75v3.5A1.75 1.75 0 0 1 9 19H5.5a1.75 1.75 0 0 1-1.75-1.75v-3.5A1.75 1.75 0 0 1 5.5 12ZM17 11.75l4 7h-8Z',
  book: 'M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25',
  bell: 'M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0',
  question: 'M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z',
  info: 'm11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z',
  check: 'm4.5 12.75 6 6 9-13.5',
  // Heroicons outline square-2-stack: Open in's Copy path.
  // The thread row's menu: Copy link, Copy thread ID (Heroicons link and hashtag).
  link: 'M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244',
  hash: 'M5.25 8.25h15m-16.5 7.5h15m-1.8-13.5-3.9 19.5m-2.1-19.5-3.9 19.5',
  copy: 'M16.5 8.25V6a2.25 2.25 0 0 0-2.25-2.25H6A2.25 2.25 0 0 0 3.75 6v8.25A2.25 2.25 0 0 0 6 16.5h2.25m8.25-8.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-7.5A2.25 2.25 0 0 1 8.25 18v-1.5m8.25-8.25h-6a2.25 2.25 0 0 0-2.25 2.25v6',
  clock: 'M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  search: 'm21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z',
  phone: 'M10.5 1.5H8.25A2.25 2.25 0 0 0 6 3.75v16.5a2.25 2.25 0 0 0 2.25 2.25h7.5A2.25 2.25 0 0 0 18 20.25V3.75a2.25 2.25 0 0 0-2.25-2.25H13.5m-3 0V3h3V1.5m-3 0h3m-3 18.75h3',
  folder:
    'M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z',
  // The folder menu's "New scratch folder" (Heroicons outline folder-plus).
  folderPlus:
    'M12 10.5v6m3-3H9m4.06-7.19-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z',
  // The Projects header in the sidebar while the section is open (Heroicons outline folder-open); closed it is `folder`.
  folderOpen:
    'M3.75 9.776c.112-.017.227-.026.344-.026h15.812c.117 0 .232.009.344.026m-16.5 0a2.25 2.25 0 0 0-1.883 2.542l.857 6a2.25 2.25 0 0 0 2.227 1.932H19.05a2.25 2.25 0 0 0 2.227-1.932l.857-6a2.25 2.25 0 0 0-1.883-2.542m-16.5 0V6A2.25 2.25 0 0 1 6 3.75h3.879a1.5 1.5 0 0 1 1.06.44l2.122 2.12a1.5 1.5 0 0 0 1.06.44H18A2.25 2.25 0 0 1 20.25 9v.776',
  back: 'M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18',
  // The GitHub mark as an outline (the What's new bar's release link).
  github: 'M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21',
  external: 'M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25',
  comment:
    'M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 0 1 .865-.501 48.172 48.172 0 0 0 3.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z',
  expand:
    'M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15',
  // Expand all / Fold all as chevrons (no thread header glyph looks like maximize), and the thread's full screen: a
  // window with two narrow columns at the left and a chevron pushing them away (the sidebar and the list it hides).
  unfold: 'M8.25 15 12 18.75 15.75 15m-7.5-6L12 5.25 15.75 9',
  fold: 'M15.75 19.5 12 15.75 8.25 19.5m7.5-15L12 8.25 8.25 4.5',
  panelsHide: 'M4.125 4.5h15.75c.621 0 1.125.504 1.125 1.125v12.75c0 .621-.504 1.125-1.125 1.125H4.125A1.125 1.125 0 0 1 3 18.375V5.625C3 5.004 3.504 4.5 4.125 4.5ZM7.5 4.5v15M11.25 4.5v15m6-10.5-3 3 3 3',
  // The two views (fileView.ts): a window split by its divider for Side by side, frame corners for Full screen.
  sideBySide: 'M9.75 4.5v15M4.125 19.5h15.75c.621 0 1.125-.504 1.125-1.125V5.625c0-.621-.504-1.125-1.125-1.125H4.125C3.504 4.5 3 5.004 3 5.625v12.75c0 .621.504 1.125 1.125 1.125Z',
  // An open document's Contents list (ContentsPanel.tsx; Heroicons outline list-bullet).
  contents:
    'M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM3.75 12h.007v.008H3.75V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm-.375 5.25h.007v.008H3.75v-.008Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z',
  frame: 'M3.75 8.25v-3a1.5 1.5 0 0 1 1.5-1.5h3m7.5 0h3a1.5 1.5 0 0 1 1.5 1.5v3m0 7.5v3a1.5 1.5 0 0 1-1.5 1.5h-3m-7.5 0h-3a1.5 1.5 0 0 1-1.5-1.5v-3',
  collapse:
    'M9 9V4.5M9 9H4.5M9 9 3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5 5.25 5.25',
  download: 'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3',
  photo:
    'm2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Zm10.5-11.25h.008v.008h-.008V8.25Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z',
  pen: 'm16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L6.832 19.82a4.5 4.5 0 0 1-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 0 1 1.13-1.897L16.863 4.487Zm0 0L19.5 7.125',
  cube: 'm21 7.5-9-5.25L3 7.5m18 0-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9',
  chevL: 'M15.75 19.5 8.25 12l7.5-7.5',
  // Full screen's toolbar (approval "inbox-one-fullscreen"): the pin that keeps it out (Lucide's pin, as the record draws it).
  pin: 'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  // Replaced questions (Heroicons outline): arrow-turn-down-right, warning, arrow-down.
  turnDown: 'm16.49 12 3.75 3.75m0 0-3.75 3.75m3.75-3.75H3.74V4.499',
  warn: 'M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z',
  arrowDown: 'M19.5 13.5 12 21m0 0-7.5-7.5M12 21V3',
  // Starred threads (a look over "inbox-pinned-threads"): Lucide's star, filled by CSS when starred.
  star: 'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z',
  // Pinned threads (approval "inbox-pinned-threads"): Unpin is Lucide's pin-off, Move up Heroicons' arrow-up.
  pinOff: 'M12 17v5M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89M2 2l20 20M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11',
  arrowUp: 'M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18',
  // The Inbox's Add to Priority and Remove from Priority: an arrow up to a line, an arrow down to a line.
  toTop: 'M5 4h14M12 20V9m-5 4 5-5 5 5',
  toBottom: 'M5 20h14M12 4v11m-5-4 5 5 5-5',
  // The Board's "You: …" link to the thread (Heroicons outline arrow-up-right).
  arrowUpRight: 'm4.5 19.5 15-15m0 0H8.25m11.25 0v11.25',
  // The tour's "Connect agents next →" (Heroicons outline arrow-right).
  arrowRight: 'M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3',
  // The Inbox's sound (Heroicons outline): play, and cursor-arrow-rays for "click once in this tab".
  film: 'M6 5.25h12a2.25 2.25 0 0 1 2.25 2.25v9a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25v-9A2.25 2.25 0 0 1 6 5.25ZM7.5 5.25v13.5M16.5 5.25v13.5M3.75 9.75H7.5M3.75 14.25H7.5M16.5 9.75h3.75M16.5 14.25h3.75',
  /** The onboarding tour's tag (Heroicons outline "map"). */
  map: 'M9 6.75V15m6-6v8.25m.503 3.498 4.875-2.437c.381-.19.622-.58.622-1.006V4.82c0-.836-.88-1.38-1.628-1.006l-3.869 1.934c-.317.159-.69.159-1.006 0L9.503 3.252a1.125 1.125 0 0 0-1.006 0L3.622 5.689C3.24 5.88 3 6.27 3 6.695V19.18c0 .836.88 1.38 1.628 1.006l3.869-1.934c.317-.159.69-.159 1.006 0l4.994 2.497c.317.158.69.158 1.006 0Z',
  /** A replay of a real thread (Heroicons outline "arrow-path"). */
  replay: 'M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99',
  /** The tour's Fast-forward (Heroicons outline "forward"): skip to the end of a step. */
  fastForward: 'M3 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 0 1 0 1.954l-7.108 4.061A1.125 1.125 0 0 1 3 16.811V8.69ZM12.75 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 0 1 0 1.954l-7.108 4.061a1.125 1.125 0 0 1-1.683-.977V8.69Z',
  play: 'M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.347a1.125 1.125 0 0 1 0 1.972l-11.54 6.347a1.125 1.125 0 0 1-1.667-.986V5.653Z',
  /** A recording's player (Heroicons outline "pause"). */
  pause: 'M15.75 5.25v13.5m-7.5-13.5v13.5',
  /** A recording (Heroicons outline "musical-note"): its tile and its face. */
  music:
    'm9 9 10.5-3m0 6.553v3.75a2.25 2.25 0 0 1-1.632 2.163l-1.32.377a1.803 1.803 0 1 1-.99-3.467l2.31-.66a2.25 2.25 0 0 0 1.632-2.163Zm0 0V2.25L9 5.25v10.303m0 0v3.75a2.25 2.25 0 0 1-1.632 2.163l-1.32.377a1.803 1.803 0 0 1-.99-3.467l2.31-.66A2.25 2.25 0 0 0 9 15.553Z',
  clickHere:
    'M15.042 21.672 13.684 16.6m0 0-2.51 2.225.569-9.47 5.227 7.917-3.286-.672ZM12 2.25V4.5m5.834.166-1.591 1.591M20.25 10.5H18M7.757 14.743l-1.59 1.59M6 10.5H3.75m4.007-4.243-1.59-1.59',
  // Mark read (Heroicons outline check-circle), and a Send's skip (arrow-uturn-right).
  checkCircle: 'M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  // The thread header's read button (approval "inbox-thread-header", 2026-11-02; the owner picked option 2 of the
  // icon options): Hugeicons free Stroke Rounded "mail-open-02" (Mark read, and pressed Read) and "mail-01" (Mark
  // unread), each one icon's paths joined as one, drawn at the Inbox's 1.6 stroke (theirs is 1.5, on the same 24 grid).
  // From @hugeicons/core-free-icons 4.4.0 (https://hugeicons.com, https://github.com/hugeicons/hugeicons), MIT License,
  // Copyright (c) 2025 Hugeicons: permission is hereby granted, free of charge, to use, copy, modify, merge, publish,
  // distribute, sublicense, and/or sell copies, subject to this notice; THE SOFTWARE IS PROVIDED "AS IS", WITHOUT
  // WARRANTY OF ANY KIND. Only the free MIT set; no Hugeicons Pro icon.
  mailOpen:
    'M2.01592 14.551C2.08186 17.5843 2.11484 19.1009 3.24611 20.2241C4.37738 21.3473 5.95183 21.3862 9.10072 21.4641C11.0393 21.512 12.9607 21.512 14.8993 21.4641C18.0482 21.3862 19.6226 21.3473 20.7539 20.2241C21.8852 19.1009 21.9181 17.5843 21.9841 14.551C22.0164 13.0649 21.9995 11.5934 21.9334 10.0921C21.8924 9.15964 21.8719 8.69341 21.6354 8.27984C21.3989 7.86628 20.9913 7.59935 20.176 7.0655L16.4152 4.60286C14.2742 3.20096 13.2038 2.5 12 2.5C10.7962 2.5 9.72577 3.20095 7.58483 4.60286L3.82397 7.0655C3.00869 7.59935 2.60106 7.86628 2.36459 8.27984C2.12812 8.69341 2.1076 9.15965 2.06656 10.0921C2.00049 11.5934 1.98361 13.0649 2.01592 14.551Z M2 9.5L6.26537 12.5896C6.73556 12.9302 7.16587 13.2419 7.564 13.5247C8.6401 14.2891 9.41661 14.5 10.7362 14.5H13.2638C14.5834 14.5 15.3599 14.2891 16.436 13.5247C16.8341 13.2419 17.2644 12.9302 17.7346 12.5896L22 9.5',
  mail: 'M2 6L8.91302 9.91697C11.4616 11.361 12.5384 11.361 15.087 9.91697L22 6 M2.01577 13.4756C2.08114 16.5412 2.11383 18.0739 3.24496 19.2094C4.37608 20.3448 5.95033 20.3843 9.09883 20.4634C11.0393 20.5122 12.9607 20.5122 14.9012 20.4634C18.0497 20.3843 19.6239 20.3448 20.7551 19.2094C21.8862 18.0739 21.9189 16.5412 21.9842 13.4756C22.0053 12.4899 22.0053 11.5101 21.9842 10.5244C21.9189 7.45886 21.8862 5.92609 20.7551 4.79066C19.6239 3.65523 18.0497 3.61568 14.9012 3.53657C12.9607 3.48781 11.0393 3.48781 9.09882 3.53656C5.95033 3.61566 4.37608 3.65521 3.24495 4.79065C2.11382 5.92608 2.08114 7.45885 2.01576 10.5244C1.99474 11.5101 1.99475 12.4899 2.01577 13.4756Z',
  // The order of the sidebar's Projects (packages/inbox/projectSort.ts), from the same Hugeicons free set and notice:
  // "sorting-01" (as added), "arrow-down-a-z" (A to Z), "clock-01" (most recent, its circle written as a path).
  sortList: 'M11.0001 8L19.0001 8.00006 M11.0001 12H16.0001 M11.0001 16H14.0001 M11.0001 4H21.0001 M5.5 21V3M5.5 21C4.79977 21 3.49153 19.0057 3 18.5M5.5 21C6.20023 21 7.50847 19.0057 8 18.5',
  sortAZ: 'M8 19V4 M16 8H20 M20 10V6C20 4.89543 19.1046 4 18 4C16.8954 4 16 4.89543 16 6V10 M16 14H18.365C19.2886 14 19.7504 14 19.8853 14.2879C20.0201 14.5758 19.7245 14.9306 19.1332 15.6402L16.8668 18.3598C16.2755 19.0694 15.9799 19.4242 16.1147 19.7121C16.2496 20 16.7114 20 17.635 20H20 M4 16C4 16 6.94596 20 8.00003 20C9.05411 20 12 16 12 16',
  sortRecent: 'M22 12A10 10 0 1 1 2 12A10 10 0 0 1 22 12Z M12 8V12L14 14',
  // Mark unread elsewhere (Heroicons outline envelope).
  envelope:
    'M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-1.07 1.916l-7.5 4.615a2.25 2.25 0 0 1-2.36 0L3.32 8.91a2.25 2.25 0 0 1-1.07-1.916V6.75',
  // The "Sound off" toast (Heroicons outline speaker-x-mark).
  mute: 'M17.25 9.75 19.5 12m0 0 2.25 2.25M19.5 12l2.25-2.25M19.5 12l-2.25 2.25m-10.5-6 4.72-4.72a.75.75 0 0 1 1.28.53v15.88a.75.75 0 0 1-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.009 9.009 0 0 1 2.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75Z',
  forward: 'm15 15 6-6m0 0-6-6m6 6H9a6 6 0 0 0 0 12h3',
  // A message's New thread from this message (Heroicons outline arrow-right-start-on-rectangle): moved out to another place.
  moveOut: 'M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15m3 0 3-3m0 0-3-3m3 3H9',
  // Folded messages (Heroicons outline rectangle-stack): the "N earlier messages" fold.
  stack:
    'M6 6.878V6a2.25 2.25 0 0 1 2.25-2.25h7.5A2.25 2.25 0 0 1 18 6v.878m-12 0c.235-.083.487-.128.75-.128h10.5c.263 0 .515.045.75.128m-12 0A2.25 2.25 0 0 0 4.5 9v.878m13.5-3A2.25 2.25 0 0 1 19.5 9v.878m0 0a2.246 2.246 0 0 0-.75-.128H5.25c-.263 0-.515.045-.75.128m15 0A2.25 2.25 0 0 1 21 12v6a2.25 2.25 0 0 1-2.25 2.25H5.25A2.25 2.25 0 0 1 3 18v-6c0-.98.626-1.813 1.5-2.122',
  // Settings' sections and Pair a phone (Heroicons outline): cpu-chip, circle-stack, wifi, globe-alt,
  // lock-closed, arrow-path, x-circle, exclamation-circle, minus-circle.
  chip: 'M8.25 3v1.5M4.5 8.25H3m18 0h-1.5M4.5 12H3m18 0h-1.5m-15 3.75H3m18 0h-1.5M8.25 19.5V21M12 3v1.5m0 15V21m3.75-18v1.5m0 15V21m-9-1.5h10.5a2.25 2.25 0 0 0 2.25-2.25V6.75a2.25 2.25 0 0 0-2.25-2.25H6.75A2.25 2.25 0 0 0 4.5 6.75v10.5a2.25 2.25 0 0 0 2.25 2.25Zm.75-12h9v9h-9v-9Z',
  disk: 'M20.25 6.375c0 2.278-3.694 4.125-8.25 4.125S3.75 8.653 3.75 6.375m16.5 0c0-2.278-3.694-4.125-8.25-4.125S3.75 4.097 3.75 6.375m16.5 0v11.25c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125V6.375m16.5 0v3.75m-16.5-3.75v3.75m16.5 0v3.75C20.25 16.153 16.556 18 12 18s-8.25-1.847-8.25-4.125v-3.75m16.5 0c0 2.278-3.694 4.125-8.25 4.125s-8.25-1.847-8.25-4.125',
  // A drive in the folder menu and the folder browser's places (Heroicons outline server).
  drive:
    'M21.75 17.25v-.228a4.5 4.5 0 0 0-.12-1.03l-2.268-9.64a3.375 3.375 0 0 0-3.285-2.602H7.923a3.375 3.375 0 0 0-3.285 2.602l-2.268 9.64a4.5 4.5 0 0 0-.12 1.03v.228m19.5 0a3 3 0 0 1-3 3H5.25a3 3 0 0 1-3-3m19.5 0a3 3 0 0 0-3-3H5.25a3 3 0 0 0-3 3m16.5 0h.008v.008h-.008v-.008Zm-3 0h.008v.008h-.008v-.008Z',
  wifi: 'M8.288 15.038a5.25 5.25 0 0 1 7.424 0M5.106 11.856c3.807-3.808 9.98-3.808 13.788 0M1.924 8.674c5.565-5.565 14.587-5.565 20.152 0M12.53 18.22l-.53.53-.53-.53a.75.75 0 0 1 1.06 0Z',
  globe:
    'M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418',
  lock: 'M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z',
  eyeOff: 'M3.98 8.223A10.477 10.477 0 0 0 1.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.756 0 8.773 3.162 10.065 7.498a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.242 4.242L9.88 9.88',
  refresh: 'M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99',
  xCircle: 'm9.75 9.75 4.5 4.5m0-4.5-4.5 4.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  excl: 'M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z',
  minus: 'M15 12H9m12 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  // The picks' Tidy and Combine (the Inbox's multi-select sheet and menus).
  brush: 'M9.53 16.122a3 3 0 0 0-5.78 1.128 2.25 2.25 0 0 1-2.4 2.245 4.5 4.5 0 0 0 8.4-2.245c0-.399-.078-.78-.22-1.128Zm0 0a15.998 15.998 0 0 0 3.388-1.62m-5.043-.025a15.994 15.994 0 0 1 1.622-3.395m3.42 3.42a15.995 15.995 0 0 0 4.764-4.648l3.876-5.814a1.151 1.151 0 0 0-1.597-1.597L14.146 6.32a15.996 15.996 0 0 0-4.649 4.763m3.42 3.42a6.776 6.776 0 0 0-3.42-3.42',
  swap: 'M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5',
  // An action item (approval "inbox-next-actions"): a ticked box, and the eye of "is watching".
  todo: 'M9 12.75 11.25 15 15 9.75M6.75 3.75h10.5a3 3 0 0 1 3 3v10.5a3 3 0 0 1-3 3H6.75a3 3 0 0 1-3-3V6.75a3 3 0 0 1 3-3Z',
  // A list row's open action items (approval "inbox-row-action-icon", A2): the same box with its tick taken out; and
  // the row's open questions (Q3): Lucide's message-circle-question-mark (ISC), its three paths as one.
  todoOpen: 'M6.75 3.75h10.5a3 3 0 0 1 3 3v10.5a3 3 0 0 1-3 3H6.75a3 3 0 0 1-3-3V6.75a3 3 0 0 1 3-3Z',
  questionBubble: 'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01',
  eye: 'M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  terminal: 'm6.75 7.5 3 2.25-3 2.25m4.5 0h3m-9 8.25h13.5A2.25 2.25 0 0 0 21 18V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v12a2.25 2.25 0 0 0 2.25 2.25Z',
  // The Board (Heroicons outline view-columns), New card (plus), a card the person made (user), Icebox (a snowflake, as the mock: Lucide snowflake).
  board: 'M9 4.5v15m6-15v15m-10.875 0h15.75c.621 0 1.125-.504 1.125-1.125V5.625c0-.621-.504-1.125-1.125-1.125H4.125C3.504 4.5 3 5.004 3 5.625v12.75c0 .621.504 1.125 1.125 1.125Z',
  /** A spreadsheet: a table with a header row and three columns, in the outline style. */
  table: 'M3.375 4.5h17.25c.621 0 1.125.504 1.125 1.125v12.75c0 .621-.504 1.125-1.125 1.125H3.375A1.125 1.125 0 0 1 2.25 18.375V5.625c0-.621.504-1.125 1.125-1.125ZM2.25 9.75h19.5M2.25 14.625h19.5M9 9.75v9.75M15.75 9.75v9.75',
  /** Grid (approval "inbox-agent-grid"): Heroicons outline squares-2x2. */
  grid: 'M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25a2.25 2.25 0 0 1-2.25-2.25v-2.25Z',
  /** A routine: a rounded play mark, in the outline style. */
  scheduled: 'M6 6Q6 4 7.74 4.99L18.26 11.01Q20 12 18.26 12.99L7.74 19.01Q6 20 6 18Z',
  plus: 'M12 4.5v15m7.5-7.5h-15',
  cloud: 'M2.25 15a4.5 4.5 0 0 0 4.5 4.5H18a3.75 3.75 0 0 0 1.332-7.257 3 3 0 0 0-3.758-3.848 5.25 5.25 0 0 0-10.233 2.33A4.502 4.502 0 0 0 2.25 15Z',
  user: 'M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z',
  snowflake: 'm10 20-1.25-2.5L6 18M10 4 8.75 6.5 6 6m8 14 1.25-2.5L18 18M14 4l1.25 2.5L18 6m-1 15-3-6h-4m7-12-3 6 1.5 3M2 12h6.5L10 9m10 1-1.5 2 1.5 2m2-2h-6.5L14 15M4 10l1.5 2L4 14m3 7 3-6-1.5-3M7 3l3 6h4',
  // The shortcut map's button beside light and dark.
  keyboard: 'M3.75 6.75h16.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5H3.75a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5ZM6.5 10.25h.01m3 0h.01m3 0h.01m3 0h.01m3 0h.01M8.25 13.75h7.5',
  // Settings → Capabilities (Heroicons outline puzzle-piece).
  puzzle:
    'M14.25 6.087c0-.355.186-.676.401-.959.221-.29.349-.634.349-1.003 0-1.036-1.007-1.875-2.25-1.875s-2.25.84-2.25 1.875c0 .369.128.713.349 1.003.215.283.401.604.401.959v0a.64.64 0 0 1-.657.643 48.39 48.39 0 0 1-4.163-.3c.186 1.613.293 3.25.315 4.907a.656.656 0 0 1-.658.663v0c-.355 0-.676-.186-.959-.401a1.647 1.647 0 0 0-1.003-.349c-1.036 0-1.875 1.007-1.875 2.25s.84 2.25 1.875 2.25c.369 0 .713-.128 1.003-.349.283-.215.604-.401.959-.401v0c.31 0 .555.26.532.57a48.039 48.039 0 0 1-.642 5.056c1.518.19 3.058.309 4.616.354a.64.64 0 0 0 .657-.643v0c0-.355-.186-.676-.401-.959a1.647 1.647 0 0 1-.349-1.003c0-1.035 1.008-1.875 2.25-1.875 1.243 0 2.25.84 2.25 1.875 0 .369-.128.713-.349 1.003-.215.283-.4.604-.4.959v0c0 .333.277.599.61.58a48.1 48.1 0 0 0 5.427-.63 48.05 48.05 0 0 0 .582-4.717.532.532 0 0 0-.533-.57v0c-.355 0-.676.186-.959.401-.29.221-.634.349-1.003.349-1.035 0-1.875-1.007-1.875-2.25s.84-2.25 1.875-2.25c.37 0 .713.128 1.003.349.283.215.604.401.96.401v0a.656.656 0 0 0 .658-.663 48.422 48.422 0 0 0-.37-5.36c-1.886.342-3.81.574-5.766.689a.578.578 0 0 1-.61-.58v0Z',
  // Pull requests (code review in the Inbox, phase 2): the sidebar row (Lucide git-pull-request), and Whole stack (Lucide layers).
  // Reviews: the sidebar row, and a local review's mark (Lucide laptop).
  reviews: 'M9 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M9 12l2 2 4-4M14 4h6v6',
  laptop: 'M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM2 20h20',
  pullRequest: 'M6 9v12M13 6h3a2 2 0 0 1 2 2v7M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  layers: 'm12 3-9 4.5 9 4.5 9-4.5L12 3ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  // Clone from a git URL (the Inbox's New message): a branch mark, the circles drawn as arcs.
  gitBranch: 'M8.2 6a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0ZM8.2 18a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0ZM20.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0ZM6 8.2v7.6M18 10.2c0 4-6 3-10.5 6.3',
  // Drafts' delete (Heroicons outline trash).
  trash:
    'm14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0',
} as const;

export type IconName = keyof typeof PATHS;

/** Tailscale's nine dots, in the current colour (the phone path's mark). */
export function TailscaleMark({ size = 16 }: { size?: number }) {
  const dots: [number, number, number][] = [
    [4, 4, 0.3], [12, 4, 0.3], [20, 4, 0.3],
    [4, 12, 1], [12, 12, 1], [20, 12, 1],
    [4, 20, 0.3], [12, 20, 1], [20, 20, 0.3],
  ];
  return (
    <svg className="ib-tsmark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {dots.map(([x, y, o]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r={2.7} fill="currentColor" opacity={o} />
      ))}
    </svg>
  );
}

export function Icon({ name, size, className }: { name: IconName; size?: number; className?: string }) {
  const style = size ? ({ width: size, height: size } as React.CSSProperties) : undefined;
  return (
    <svg className={`ib-ic${className ? ` ${className}` : ''}`} viewBox="0 0 24 24" style={style} aria-hidden="true" focusable="false" data-icon={name}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * IconBook, outline 16 px, of Pierre's icons 2.0 beta (Apache-2.0, https://github.com/pierrecomputer/pierre), colours
 * through currentColor: a plan card's mark (plan-card/PlanCardView.tsx), on its band and its full plan's tile.
 */
export function PlanBookGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" focusable="false" data-plan-book="">
      <path fill="currentColor" d="M12.5 0.375C13.3975 0.375 14.125 1.10254 14.125 2V11C14.125 11.6621 13.7283 12.2302 13.1602 12.4834C13.0631 12.5675 12.9688 12.6453 12.8818 12.7139C12.6484 12.8978 12.5 13.1814 12.5 13.5C12.5 13.8768 12.7087 14.2045 13.0166 14.375H13.5C13.8452 14.375 14.125 14.6548 14.125 15C14.125 15.3452 13.8452 15.625 13.5 15.625H4C2.82639 15.625 1.875 14.6736 1.875 13.5V3C1.875 1.55025 3.05025 0.375 4.5 0.375H12.5ZM4 12.625C3.51675 12.625 3.125 13.0168 3.125 13.5C3.125 13.9832 3.51675 14.375 4 14.375H11.7041C11.5749 14.1104 11.5 13.8143 11.5 13.5C11.5 13.1862 11.5724 12.8892 11.7012 12.625H4ZM4.5 1.625C3.74061 1.625 3.125 2.24061 3.125 3V11.5645C3.39199 11.4436 3.68785 11.375 4 11.375H4.5V1.625ZM5.5 11.375H12.5C12.7071 11.375 12.875 11.2071 12.875 11V2C12.875 1.79289 12.7071 1.625 12.5 1.625H5.5V11.375Z" />
    </svg>
  );
}

/** Monochrome tab glyphs for the harness picker (the record's, in the muted colour). */
const TAB_GLYPHS: Partial<Record<string, string>> = {
  cursor: 'M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z M12 12l8.5-4.75 M12 12v9.5 M12 12 3.5 7.25',
  vscode: 'M17 3.5 7.5 12l9.5 8.5 3.5-1.7V5.2Z M17 3.5v17 M7.5 12 3.5 9 M7.5 12 3.5 15',
  gemini: 'M12 2.5c.9 5 3.6 8.6 9.5 9.5-5.9.9-8.6 4.5-9.5 9.5-.9-5-3.6-8.6-9.5-9.5 5.9-.9 8.6-4.5 9.5-9.5Z',
  // Qwen Code: its hexagon around a turned triangle, three bands as one pinwheel.
  qwen: 'M12 2.5 20.23 7.25v9.5L12 21.5 3.77 16.75v-9.5Z M8.97 10.25h6.06L12 15.5Z M8.97 10.25 12 2.5 M15.03 10.25l5.2 6.5 M12 15.5l-8.23 1.25',
  zed: 'M4 4h16v16H4Z M8 8.5h8l-8 7h8',
  // Grok Build: the plain letter G its host mark draws (ownMark `grok`).
  grok: 'M17.6 8.4A6.6 6.6 0 1 0 18.6 12H12.6',
  // DeepSeek Harness: a plain letter D over a wave, drawn here (no brand asset in the repo).
  dsh: 'M6 4h5a7 7 0 0 1 0 14H6Z M3 21c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0',
  // Cline: its bot head (the rounded head with a bump on top, pointed sides, two upright eyes), traced from Cline's
  // own icon (cline/cline assets/branding/logos/cline-icon-white.svg) as an outline.
  cline:
    'M9.6 5.3A2.55 2.55 0 1 1 14.4 5.3H17.9A2.4 2.4 0 0 1 20.3 7.7V10.6L22.9 13.6 20.3 16.7V19.6A2.4 2.4 0 0 1 17.9 22H6.1A2.4 2.4 0 0 1 3.7 19.6V16.7L1.1 13.6 3.7 10.6V7.7A2.4 2.4 0 0 1 6.1 5.3Z M8.9 11.6v4 M15.1 11.6v4',
  // OpenClaw lobster mark, from openclaw/openclaw ui/src/components/icon-data-tools.ts, MIT, Copyright (c) 2026 OpenClaw Foundation.
  openclaw:
    'M9.6 21.4V19.6C7.2 18.6 4.8 14.8 4.8 10.6 4.8 6.6 7.6 3.4 12 3.4S19.2 6.6 19.2 10.6C19.2 14.8 16.8 18.6 14.4 19.6V21.4 M9.6 19.6C11.2 20.2 12.8 20.2 14.4 19.6 M4.8 9.6C2.4 8.8 1.4 10.6 2.2 12.4 3 14 4.6 13.4 5.2 11.8 M19.2 9.6C21.6 8.8 22.6 10.6 21.8 12.4 21 14 19.4 13.4 18.8 11.8 M9.4 3.8 7.4 1.8 M14.6 3.8 16.6 1.8 M9.8 8.4V8.6 M14.2 8.4V8.6',
};

export function TabGlyph({ harness }: { harness: string }) {
  if (harness === 'codex') return <CodexIcon className="ib-tglyph ib-img" />;
  if (harness === 'muse') return <MuseIcon className="ib-tglyph ib-img" />;
  if (harness === 'hermes') return <HermesAgentIcon className="ib-tglyph" />;
  const d = TAB_GLYPHS[harness];
  if (!d) return null;
  return (
    <svg className="ib-tglyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}

/** Conductor's own mark (conductor.build), for an agent the Inbox started in Conductor's cloud and for its account. */
export const CONDUCTOR_MARK_DATA_URI =
  'data:image/png;base64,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';

/** A host's own mark (a brand mark ui carries, or the glyph drawn here for it), or null when it has none. */
function ownMark(host: string | null | undefined): React.ReactNode | null {
  switch (host) {
    case 'claude-code':
    case 'claude':
    case 'claude-app':
    case 'cloud-claude':
      return <ClaudeIcon />;
    case 'cloud-grok':
      return <GrokBotIcon />;
    case 'gemini':
    case 'qwen':
    case 'zed':
    case 'vscode':
    case 'dsh':
      return (
        <svg className="ib-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d={TAB_GLYPHS[host]} />
        </svg>
      );
    case 'pi':
      return <PiIcon />;
    case 'oh-my-pi':
      // Oh My Pi's own π, in its own colours in every theme, an image like Antigravity's (its gradient keeps its id to itself).
      return <img src={OH_MY_PI_MARK_DATA_URI} alt="" aria-hidden="true" draggable={false} data-mark="oh-my-pi" />;
    case 'hermes':
      return <HermesAgentIcon />;
    case 'opencode':
      return <OpenCodeIcon />;
    case 'codex':
      return <CodexIcon />;
    case 'cursor':
      return <CursorIcon />;
    case 't3':
      return <T3Icon />;
    case 'conductor':
      // An agent in Conductor's cloud: Conductor's mark, in its own colours in every theme.
      return <img src={CONDUCTOR_MARK_DATA_URI} alt="" aria-hidden="true" draggable={false} data-mark="conductor" />;
    case 'antigravity':
      // Its own colours in every theme, an image like Codex's (the artwork's mask and filters keep their ids to itself).
      return <img src={ANTIGRAVITY_MARK_DATA_URI} alt="" aria-hidden="true" draggable={false} />;
    case 'cloud':
      return (
        <svg className="ib-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M2.25 15a4.5 4.5 0 0 0 4.5 4.5H18a3.75 3.75 0 0 0 1.332-7.257 3 3 0 0 0-3.758-3.848 5.25 5.25 0 0 0-10.233 2.33A4.502 4.502 0 0 0 2.25 15Z" />
        </svg>
      );
    case 'cloud-dot':
      // A ChatGPT dot: its face (a soft scalloped blob with two closed, smiling eyes), drawn here as a line mark from the
      // icon ChatGPT shows beside a Dot (no brand asset in the repo). The attributes are the fallback outside `.ib-mk`.
      return (
        <svg className="ib-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-mark="cloud-dot" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
          <path d={CHATGPT_DOT_FACE_PATH} />
        </svg>
      );
    case 'cloud-hermes':
      return <HermesAgentIcon />;
    case 'cline':
      return <ClineIcon />;
    case 'openclaw':
    case 'cloud-openclaw':
      // OpenClaw's mascot, in its own colours in every theme, an image like Antigravity's.
      return <img src={OPENCLAW_MARK_DATA_URI} alt="" aria-hidden="true" draggable={false} />;
    case 'muse':
    case 'cloud-muse':
      return <MuseIcon />;
    case 'mistral-vibe':
      return <VibeIcon />;
    case 'grok':
      // Grok Build: a plain letter G, drawn here (no brand asset in the repo).
      return (
        <svg className="ib-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M17.6 8.4A6.6 6.6 0 1 0 18.6 12H12.6" />
        </svg>
      );
    case 'cloud-devin':
      // Devin in the cloud: a plain letter D, drawn here (no brand asset in the repo).
      return (
        <svg className="ib-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-mark="cloud-devin">
          <path d={DEVIN_D_PATH} />
        </svg>
      );
    default:
      return null;
  }
}

/** Whether `HostMark` draws this host's own mark, not the neutral glyph: for a place that would rather draw something else than the neutral glyph. */
export function hostHasMark(host: string | null | undefined): boolean {
  return ownMark(host) !== null;
}

/** The mark for an agent host: the real brand marks for the hosts ui carries, a neutral glyph otherwise. */
/** `children`: drawn inside the mark's box after it (the Inbox's Rex status mark on its corner). */
export function HostMark({ host, big, children }: { host: string | null | undefined; big?: boolean; children?: React.ReactNode }) {
  return (
    <span className={`ib-mk${big ? ' ib-big' : ''}`}>
      {ownMark(host) ?? <Icon name="code" />}
      {children}
    </span>
  );
}

export function AuthorMark({ author, big }: { author: InboxAuthor | null | undefined; big?: boolean }) {
  // An Oh My Pi session's messages are a `pi` author named "Oh My Pi": its own mark.
  return <HostMark host={author?.kind === 'agent' ? inboxMarkHost(author.host, undefined, author.name) : null} big={big} />;
}
