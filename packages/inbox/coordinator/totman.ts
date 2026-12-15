import type { CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import claudeCode from '../assets/totman/claude-code.svg';
import codex from '../assets/totman/codex.svg';
import antigravity from '../assets/totman/antigravity.svg';
import opencode from '../assets/totman/opencode.svg';
import pi from '../assets/totman/pi.svg';
import ohMyPi from '../assets/totman/oh-my-pi.svg';
import mistralVibe from '../assets/totman/mistral-vibe.svg';
import museCode from '../assets/totman/muse-code.svg';
import cline from '../assets/totman/cline.svg';
import openclaw from '../assets/totman/openclaw.svg';
import hermesAgent from '../assets/totman/hermes-agent.svg';
import qwenCode from '../assets/totman/qwen-code.svg';
import deepseekHarness from '../assets/totman/deepseek-harness.svg';
import t3Code from '../assets/totman/t3-code.svg';
import cursor from '../assets/totman/cursor.svg';
import geminiCli from '../assets/totman/gemini-cli.svg';
import vsCode from '../assets/totman/vs-code.svg';
import zed from '../assets/totman/zed.svg';
import claudeApp from '../assets/totman/claude-app.svg';
import orca from '../assets/totman/orca.svg';
import devin from '../assets/totman/devin.svg';
import goose from '../assets/totman/goose.svg';
import amp from '../assets/totman/amp.svg';
import kiro from '../assets/totman/kiro.svg';
import jetbrains from '../assets/totman/jetbrains.svg';
import otherMcp from '../assets/totman/other-mcp.svg';
import classicTotman from '../assets/totman/classic-totman.svg';
import releaseCaptain from '../assets/totman/release-captain.svg';
import mailCarrier from '../assets/totman/mail-carrier.svg';
import prReviewer from '../assets/totman/pr-reviewer.svg';
import securityGuard from '../assets/totman/security-guard.svg';
import librarian from '../assets/totman/librarian.svg';
import buildEngineer from '../assets/totman/build-engineer.svg';
import detective from '../assets/totman/detective.svg';
import artist from '../assets/totman/artist.svg';
import nightOwl from '../assets/totman/night-owl.svg';
import rocketPilot from '../assets/totman/rocket-pilot.svg';
import photographer from '../assets/totman/photographer.svg';

/** Each crew member's picture (the crew's order and keys: packages/shared/inbox/coordinator-tot.ts). */
export const TOT_ART: Record<CoordinatorTot, string> = {
  'claude-code': claudeCode,
  codex,
  antigravity,
  opencode,
  pi,
  'oh-my-pi': ohMyPi,
  'mistral-vibe': mistralVibe,
  'muse-code': museCode,
  cline,
  openclaw,
  'hermes-agent': hermesAgent,
  'qwen-code': qwenCode,
  'deepseek-harness': deepseekHarness,
  't3-code': t3Code,
  cursor,
  'gemini-cli': geminiCli,
  'vs-code': vsCode,
  zed,
  'claude-app': claudeApp,
  orca,
  devin,
  goose,
  amp,
  kiro,
  jetbrains,
  'other-mcp': otherMcp,
  'classic-totman': classicTotman,
  'release-captain': releaseCaptain,
  'mail-carrier': mailCarrier,
  'pr-reviewer': prReviewer,
  'security-guard': securityGuard,
  librarian,
  'build-engineer': buildEngineer,
  detective,
  artist,
  'night-owl': nightOwl,
  'rocket-pilot': rocketPilot,
  photographer,
};

/** What a screen reader says for each: the picker's choices. */
export const TOT_NAMES: Record<CoordinatorTot, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
  'oh-my-pi': 'Oh My Pi',
  'mistral-vibe': 'Mistral Vibe',
  'muse-code': 'Muse Code',
  cline: 'Cline',
  openclaw: 'OpenClaw',
  'hermes-agent': 'Hermes Agent',
  'qwen-code': 'Qwen Code',
  'deepseek-harness': 'DeepSeek Harness',
  't3-code': 'T3 Code',
  cursor: 'Cursor',
  'gemini-cli': 'Gemini CLI',
  'vs-code': 'VS Code',
  zed: 'Zed',
  'claude-app': 'Claude app',
  orca: 'Orca',
  devin: 'Devin',
  goose: 'Goose',
  amp: 'Amp',
  kiro: 'Kiro',
  jetbrains: 'JetBrains',
  'other-mcp': 'Other MCP',
  'classic-totman': 'Classic Tot',
  'release-captain': 'Release captain',
  'mail-carrier': 'Mail carrier',
  'pr-reviewer': 'PR reviewer',
  'security-guard': 'Security guard',
  librarian: 'Librarian',
  'build-engineer': 'Build engineer',
  detective: 'Detective',
  artist: 'Artist',
  'night-owl': 'Night owl',
  'rocket-pilot': 'Rocket pilot',
  photographer: 'Photographer',
};
