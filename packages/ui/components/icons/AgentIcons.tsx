/**
 * Agent brand marks, inlined as components so the single-file review bundle has
 * no external asset dependency.
 */

import { useId } from 'react';
import type React from 'react';
import { MUSE_MARK_GRADIENT, MUSE_MARK_PATH, MUSE_MARK_STOPS } from './museMark';
import { HERMES_AGENT_MASK_DARK, HERMES_AGENT_MASK_LIGHT } from './hermesAgentMask';
import { CLINE_BOT_PATHS } from './clineMark';
import { ANTIGRAVITY_MARK_DATA_URI } from './antigravityMark';
import { GROK_BUILD_MASK } from './grokBuildMark';

const HERMES_AGENT_STYLE = {
  '--ib-hermes-light': `url("${HERMES_AGENT_MASK_LIGHT}")`,
  '--ib-hermes-dark': `url("${HERMES_AGENT_MASK_DARK}")`,
  backgroundColor: 'currentColor',
  WebkitMaskImage: 'var(--ib-hermes-mask, var(--ib-hermes-light))',
  maskImage: 'var(--ib-hermes-mask, var(--ib-hermes-light))',
  WebkitMaskSize: 'contain',
  maskSize: 'contain',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
} as React.CSSProperties;

export function HermesAgentIcon({ className }: { className?: string }) {
  return <svg viewBox="0 0 24 24" className={className ? `ib-hermes ${className}` : 'ib-hermes'} style={HERMES_AGENT_STYLE} aria-hidden="true" focusable="false" data-mark="hermes" />;
}

export function ClaudeIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path d="m6.283 21.28 6.293-3.531.106-.306-.106-.171h-.307l-1.051-.065-3.596-.097-3.118-.13-3.021-.162-.761-.161-.712-.94.073-.469.639-.429.916.08 2.023.138 3.037.209 2.203.13 3.263.339h.518l.073-.21-.177-.129-.138-.13-3.142-2.129-3.401-2.25-1.782-1.296-.963-.656-.486-.616-.21-1.343.875-.963 1.175.08.3.08 1.19.915 2.542 1.967 3.319 2.445.486.404.194-.138.024-.097-.218-.365-1.806-3.263-1.926-3.32-.857-1.375-.227-.825c-.08-.339-.138-.624-.138-.972L8.384.177 8.935 0l1.328.177.56.486.824 1.887 1.337 2.972 2.073 4.04.607 1.199.324 1.11.121.339h.21v-.194l.17-2.276.315-2.795.307-3.596.106-1.012.501-1.214.995-.657.778.372.639.916-.088.591-.381 2.471-.745 3.87-.485 2.591h.282l.324-.324 1.311-1.74 2.203-2.754.972-1.093 1.133-1.207.728-.574h1.376l1.013 1.505-.454 1.555-1.416 1.797-1.175 1.522-1.685 2.268-1.051 1.814.097.144.25-.023 3.805-.81 2.056-.372 2.454-.421 1.11.518.12.527-.436 1.078-2.624.648-3.077.615-4.582 1.084-.057.041.065.08 2.065.195.883.047h2.162l4.025.3 1.052.696.63.851-.106.647-1.619.825-2.186-.518-5.1-1.214-1.75-.436h-.242v.145l1.458 1.425 2.671 2.412 3.346 3.11.17.769-.43.607-.453-.065-2.939-2.211-1.134-.996-2.568-2.162h-.17v.227l.591.866 3.125 4.697.162 1.441-.226.468-.81.283-.89-.162-1.829-2.568-1.888-2.891-1.522-2.592-.186.106-.898 9.677-.421.495-.972.371-.81-.615-.43-.996.43-1.967.518-2.568.422-2.041.38-2.535.226-.842-.015-.056-.185.023-1.912 2.624-2.906 3.928-2.3 2.462-.551.218-.954-.494.088-.883.533-.787 3.184-4.049 1.919-2.509 1.24-1.449-.009-.21h-.073l-8.455 5.49-1.505.194-.648-.607.08-.995.307-.324 2.542-1.749-.009.008z" fill="#d97757" />
    </svg>
  );
}

/** OpenAI's knot, from the header of developers.openai.com (its viewBox): Codex's mark, in the text colour. */
export const OPENAI_KNOT_PATH = "M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z";
export function CodexIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="100 100 411 411" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="codex">
      <path fill="currentColor" stroke="none" fillRule="evenodd" clipRule="evenodd" d={OPENAI_KNOT_PATH} />
    </svg>
  );
}

/** Devin's mark, from devin.ai/favicon.svg (black there), in the text colour: Devin in the cloud and Devin Desktop. */
export const DEVIN_MARK_PATH = "M70 159.333V91.3471C70 88.3592 71.594 85.5983 74.1816 84.1044L133.043 50.1205C135.631 48.6265 138.819 48.6265 141.407 50.1205L200.269 84.1044C202.856 85.5983 204.45 88.3592 204.45 91.3471V126.068C204.708 137.606 210.806 148.734 221.531 154.926C232.256 161.117 244.942 160.834 255.063 155.289L285.132 137.929C287.719 136.435 290.907 136.435 293.495 137.929L352.357 171.913C354.944 173.406 356.538 176.167 356.538 179.155V247.123C356.538 250.111 354.944 252.872 352.357 254.366L293.495 288.35C290.907 289.844 287.719 289.844 285.132 288.35L255.306 271.13C245.146 265.456 232.344 265.117 221.534 271.358C210.809 277.55 204.711 288.678 204.453 300.215V334.926C204.453 337.914 202.859 340.675 200.271 342.169L141.41 376.153C138.822 377.647 135.634 377.647 133.046 376.153L74.1845 342.169C71.5969 340.675 70.0028 337.914 70.0028 334.926V266.959C70.0029 263.971 71.5969 261.21 74.1845 259.716L133.046 225.732C135.634 224.238 138.822 224.238 141.41 225.732L171.547 243.132C181.656 248.638 194.306 248.906 205.005 242.729C215.815 236.488 221.922 225.231 222.088 213.595C221.83 202.057 215.732 189.737 205.008 183.545C194.283 177.353 181.597 177.636 171.476 183.181L141.269 200.72C138.67 202.229 135.461 202.228 132.864 200.716L74.1576 166.562C71.5835 165.065 70 162.311 70 159.333Z";
export function DevinIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="40.8 40.4 345 345" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="devin">
      <path fill="currentColor" stroke="none" d={DEVIN_MARK_PATH} />
    </svg>
  );
}

/** DeepSeek's whale, from the logo on deepseek.com, in the favicon's blue in every theme: DeepSeek Harness. */
export const DEEPSEEK_WHALE_PATH = "M26.5174 3.39471C26.235 3.2567 26.1137 3.52006 25.9487 3.65346C25.8923 3.69659 25.8446 3.75294 25.7969 3.80469C25.3846 4.24516 24.9027 4.53439 24.2737 4.49989C23.3536 4.44814 22.5682 4.73737 21.8735 5.44119C21.7258 4.57349 21.2353 4.0554 20.4889 3.72304C20.0985 3.55054 19.7034 3.37746 19.4297 3.00197C19.2388 2.73459 19.1865 2.43673 19.091 2.14289C19.0301 1.96579 18.9697 1.78466 18.7656 1.75418C18.5442 1.71968 18.4574 1.90541 18.3705 2.06067C18.0232 2.69549 17.8887 3.39471 17.9019 4.10313C17.9324 5.6965 18.6051 6.96556 19.9421 7.86834C20.0939 7.97184 20.133 8.07535 20.0852 8.22658C19.9938 8.53766 19.8857 8.83955 19.7903 9.15063C19.7293 9.34901 19.6384 9.39271 19.4257 9.30588C18.692 8.9994 18.0583 8.54571 17.4982 7.99772C16.5477 7.07827 15.6881 6.06336 14.6162 5.26869C14.3644 5.08296 14.1125 4.91045 13.8521 4.746C12.7584 3.68394 13.9952 2.81164 14.2816 2.70814C14.5812 2.60003 14.3857 2.22857 13.4179 2.23317C12.4502 2.2372 11.5646 2.56151 10.4359 2.99335C10.2708 3.05832 10.0972 3.10547 9.91951 3.14457C8.8954 2.95022 7.83162 2.90709 6.72069 3.03245C4.62877 3.26533 2.95777 4.25436 1.72954 5.94261C0.254043 7.97184 -0.0932678 10.2777 0.33167 12.6824C0.778458 15.2171 2.07225 17.3153 4.06008 18.9558C6.12152 20.6567 8.49577 21.4905 11.2047 21.3306C12.8498 21.2358 14.6812 21.0155 16.7473 19.2669C17.2682 19.5262 17.8151 19.6297 18.7219 19.7074C19.4205 19.7723 20.0933 19.6729 20.6143 19.5648C21.4302 19.3923 21.3739 18.6367 21.0789 18.4981C18.6874 17.3843 19.2124 17.8374 18.7351 17.4706C19.9501 16.033 21.8063 13.4776 22.379 9.99821C22.4353 9.61409 22.5072 9.073 22.4986 8.76192C22.494 8.57216 22.5377 8.49856 22.7545 8.47671C23.3536 8.40771 23.935 8.24383 24.4692 7.94999C26.0188 7.10357 26.6439 5.71318 26.7911 4.04678C26.8129 3.79204 26.7865 3.52869 26.5174 3.39471ZM13.0143 18.3946C10.6964 16.5724 9.5722 15.9726 9.10816 15.9985C8.67402 16.0244 8.75222 16.5212 8.84768 16.8449C8.94773 17.1646 9.07768 17.3849 9.25996 17.6655C9.38589 17.8512 9.47272 18.1272 9.13404 18.3348C8.38766 18.7965 7.08985 18.1796 7.0289 18.1491C5.51833 17.2595 4.25559 16.0853 3.36546 14.4793C2.50581 12.9337 2.0067 11.2753 1.92447 9.50542C1.90262 9.07818 2.02855 8.92695 2.45406 8.84932C3.01413 8.74582 3.59144 8.72397 4.15093 8.80619C6.51656 9.15178 8.53027 10.2092 10.2185 11.8848C11.1822 12.8388 11.9114 13.979 12.6623 15.0929C13.461 16.2757 14.3201 17.4027 15.4144 18.3268C15.8008 18.6505 16.109 18.8966 16.404 19.0783C15.5144 19.1778 14.0297 19.1991 13.0143 18.3958V18.3946ZM14.1252 11.2489C14.1252 11.0591 14.277 10.9079 14.4679 10.9079C14.511 10.9079 14.5501 10.9165 14.5852 10.9292C14.6329 10.9464 14.6766 10.9723 14.7111 11.0114C14.7721 11.0718 14.8066 11.158 14.8066 11.2489C14.8066 11.4386 14.6548 11.5899 14.4639 11.5899C14.273 11.5899 14.1252 11.4386 14.1252 11.2489ZM17.5759 13.0188C17.3545 13.1096 17.1331 13.1873 16.9203 13.1959C16.5903 13.2131 16.2303 13.0791 16.0348 12.9153C15.7312 12.6605 15.5139 12.5179 15.423 12.0734C15.3839 11.8837 15.4057 11.5899 15.4402 11.4214C15.5185 11.0585 15.4316 10.8257 15.1757 10.614C14.9676 10.4415 14.7025 10.3938 14.4115 10.3938C14.3029 10.3938 14.2034 10.3461 14.1292 10.3076C14.0079 10.2472 13.9078 10.096 14.0033 9.91023C14.0338 9.84985 14.1815 9.70322 14.216 9.67734C14.6111 9.45251 15.0665 9.52612 15.488 9.6946C15.8784 9.85445 16.174 10.1477 16.5989 10.5623C17.033 11.0631 17.1112 11.2011 17.3585 11.5772C17.554 11.871 17.7317 12.1729 17.8536 12.5185C17.9272 12.7341 17.8317 12.9107 17.5759 13.0188Z";
export const DEEPSEEK_BLUE = "#4D6BFE";
export function DeepSeekIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="-0.22 -2.15 27.4 27.4" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="dsh">
      <path fill={DEEPSEEK_BLUE} stroke="none" d={DEEPSEEK_WHALE_PATH} />
    </svg>
  );
}

const GROK_BUILD_STYLE = {
  backgroundColor: 'currentColor',
  WebkitMaskImage: `url("${GROK_BUILD_MASK}")`,
  maskImage: `url("${GROK_BUILD_MASK}")`,
  WebkitMaskSize: 'contain',
  maskSize: 'contain',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
} as React.CSSProperties;

/** Grok Build: the xAI symbol its repository's README shows (grokBuildMark.ts), filled with the text colour. */
export function GrokBuildIcon({ className }: { className?: string }) {
  return <svg viewBox="0 0 24 24" className={className} style={GROK_BUILD_STYLE} aria-hidden="true" focusable="false" data-mark="grok" />;
}

// Pi brand mark: the pi.dev logo (https://pi.dev/logo.svg), the same paths as
// ProviderIcons.tsx's PiIcon and apps/marketing/public/assets/icon-pi.svg. Its
// own three colours in every theme; the viewBox crops pi.dev's 800-unit canvas
// to the mark plus an even margin so it sits level with the other marks.
export function PiIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="130 130 540 540" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path fill="#F09082" d="M165.29 165.29H517.36V400H400V282.65H165.29Z" />
      <path fill="#4D9ABF" d="M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z" />
      <path fill="#F1BE58" d="M517.36 400H634.72V634.72H517.36Z" />
    </svg>
  );
}

// GitHub Copilot brand mark — path from the official agent icon set
// (welcome.developers.workers.dev/icons/agents/copilot); the dark/light
// variants there differ only by fill, so one currentColor component covers
// both themes, like OpenCodeIcon.
export function CopilotIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 256 208" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M205.3 31.4c14 14.8 20 35.2 22.5 63.6 6.6 0 12.8 1.5 17 7.2l7.8 10.6c2.2 3 3.4 6.6 3.4 10.4v28.7a12 12 0 0 1-4.8 9.5C215.9 187.2 172.3 208 128 208c-49 0-98.2-28.3-123.2-46.6a12 12 0 0 1-4.8-9.5v-28.7c0-3.8 1.2-7.4 3.4-10.5l7.8-10.5c4.2-5.7 10.4-7.2 17-7.2 2.5-28.4 8.4-48.8 22.5-63.6C77.3 3.2 112.6 0 127.6 0h.4c14.7 0 50.4 2.9 77.3 31.4ZM128 78.7c-3 0-6.5.2-10.3.6a27.1 27.1 0 0 1-6 12.1 45 45 0 0 1-32 13c-6.8 0-13.9-1.5-19.7-5.2-5.5 1.9-10.8 4.5-11.2 11-.5 12.2-.6 24.5-.6 36.8 0 6.1 0 12.3-.2 18.5 0 3.6 2.2 6.9 5.5 8.4C79.9 185.9 105 192 128 192s48-6 74.5-18.1a9.4 9.4 0 0 0 5.5-8.4c.3-18.4 0-37-.8-55.3-.4-6.6-5.7-9.1-11.2-11-5.8 3.7-13 5.1-19.7 5.1a45 45 0 0 1-32-12.9 27.1 27.1 0 0 1-6-12.1c-3.4-.4-6.9-.5-10.3-.6Zm-27 44c5.8 0 10.5 4.6 10.5 10.4v19.2a10.4 10.4 0 0 1-20.8 0V133c0-5.8 4.6-10.4 10.4-10.4Zm53.4 0c5.8 0 10.4 4.6 10.4 10.4v19.2a10.4 10.4 0 0 1-20.8 0V133c0-5.8 4.7-10.4 10.4-10.4Zm-73-94.4c-11.2 1.1-20.6 4.8-25.4 10-10.4 11.3-8.2 40.1-2.2 46.2A31.2 31.2 0 0 0 75 91.7c6.8 0 19.6-1.5 30.1-12.2 4.7-4.5 7.5-15.7 7.2-27-.3-9.1-2.9-16.7-6.7-19.9-4.2-3.6-13.6-5.2-24.2-4.3Zm69 4.3c-3.8 3.2-6.4 10.8-6.7 19.9-.3 11.3 2.5 22.5 7.2 27a41.7 41.7 0 0 0 30 12.2c8.9 0 17-2.9 21.3-7.2 6-6.1 8.2-34.9-2.2-46.3-4.8-5-14.2-8.8-25.4-9.9-10.6-1-20 .7-24.2 4.3ZM128 56c-2.6 0-5.6.2-9 .5.4 1.7.5 3.7.7 5.7 0 1.5 0 3-.2 4.5 3.2-.3 6-.3 8.5-.3 2.6 0 5.3 0 8.5.3-.2-1.6-.2-3-.2-4.5.2-2 .3-4 .7-5.7-3.4-.3-6.4-.5-9-.5Z" />
    </svg>
  );
}

// Antigravity's own mark in its own colours (antigravityMark.ts, the Inbox's), an image like Codex's.
export function AntigravityIcon({ className }: { className?: string }) {
  return <img src={ANTIGRAVITY_MARK_DATA_URI} alt="" aria-hidden="true" draggable={false} className={className} />;
}

// Cline's bot (clineMark.ts), in currentColor like OpenCodeIcon.
export function ClineIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 112 112" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="cline">
      {CLINE_BOT_PATHS.map((d) => (
        <path key={d} d={d} fill="currentColor" />
      ))}
    </svg>
  );
}

// Cursor brand mark — from packages/ui/components/icons/app/cursor.svg
// (black rounded square + white cursor facet).
export function CursorIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path d="M28.375 4H11.625C7.41383 4 4 7.41383 4 11.625V28.375C4 32.5862 7.41383 36 11.625 36H28.375C32.5862 36 36 32.5862 36 28.375V11.625C36 7.41383 32.5862 4 28.375 4Z" fill="#000" />
      <path d="M29.6214 14.2072L20.9502 9.12249C20.6718 8.95917 20.3282 8.95917 20.0498 9.12249L11.3786 14.2072C11.1445 14.3445 11 14.5984 11 14.8733V25.1267C11 25.4012 11.1445 25.6555 11.3786 25.7928L20.0498 30.8775C20.3282 31.0408 20.6718 31.0408 20.9502 30.8775L29.6214 25.7928C29.8555 25.6555 30 25.4016 30 25.1267V14.8733C30 14.5988 29.8555 14.3445 29.6214 14.2072ZM29.0767 15.2843L20.706 30.0101C20.6494 30.1093 20.5 30.0688 20.5 29.9538V20.3115C20.5 20.1189 20.3986 19.9407 20.2342 19.8439L12.0124 15.0226C11.9147 14.9651 11.9546 14.8134 12.0678 14.8134H28.8093C29.047 14.8134 29.1956 15.0751 29.0767 15.2843Z" fill="#fff" />
    </svg>
  );
}

// OpenCode brand mark — extracted from apps/marketing/public/assets/icon-opencode-dark.svg
// (same vector ProviderIcons.tsx uses; currentColor so it adapts to theme).
export function OpenCodeIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path d="M3 32V0h26v32zM22 7H10v18h12z" fill="currentColor" />
      <path d="M10 13h12v12H10z" fill="currentColor" opacity={0.4} />
    </svg>
  );
}

// T3 Code brand mark: the plain "T3" of T3 Code's own logo (github.com/pingdotgg/t3code,
// apps/mobile/assets/widget/T3Mark.svg, MIT). Single colour there, so currentColor here; the
// viewBox is the mark's square with an even margin.
export function T3Icon({ className }: { className?: string }) {
  return (
    <svg viewBox="12.7 15.5 100 100" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="t3">
      <path
        d="M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832 93.96 78.9653 93.4533 75.1253 92.44C71.2853 91.3733 68.032 89.88 65.3653 87.96L70.4053 78.04C72.5386 79.5867 75.0186 80.8133 77.8453 81.72C80.672 82.6267 83.5253 83.08 86.4053 83.08C89.6586 83.08 92.2186 82.44 94.0853 81.16C95.952 79.88 96.8853 78.12 96.8853 75.88C96.8853 73.7467 96.0586 72.0667 94.4053 70.84C92.752 69.6133 90.0853 69 86.4053 69H80.4853V60.44L96.0853 42.76L97.5253 47.4H68.1653V37H107.365V45.4L91.8453 63.08L85.2853 59.32H89.0453C95.9253 59.32 101.125 60.8667 104.645 63.96C108.165 67.0533 109.925 71.0267 109.925 75.88C109.925 79.0267 109.099 81.9867 107.445 84.76C105.792 87.48 103.259 89.6933 99.8453 91.4C96.432 93.1067 92.0586 93.96 86.7253 93.96Z"
        fill="currentColor"
      />
    </svg>
  );
}

// Orca's mark: the one path of Orca's own logo (github.com/stablyai/orca, resources/logo.svg at 2d4f43d8e8, MIT,
// "Copyright (c) 2026 Lovecast Inc."). White there, so currentColor here; the shape itself unchanged, its group's
// translate folded into the viewBox, which is cropped to the shape so it reads at 16px.
export function OrcaIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="6.67 70.67 318.6 202.67" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="orca">
      <path
        d="m 177.81311,248.33334 c 23.82304,-41.29793 40.54045,-66.84626 49.51207,-75.66667 6.81685,-6.70196 10.07373,-8.7374 20.07265,-12.54475 34.57822,-13.16655 61.04674,-26.78733 72.37222,-37.24295 9.62924,-8.88966 9.34286,-9.01142 -23.43671,-9.964 -35.71756,-1.03796 -43.72989,0.42119 -62.17546,11.323 -16.72118,9.88265 -34.20103,30.11225 -42.74704,49.47157 -2.57353,5.82985 -14.81294,44.3056 -27.96399,87.90747 -2.86036,9.48343 -3.02466,11.71633 -0.86213,11.71633 0.44382,0 7.29659,-11.25 15.22839,-25 z m -65.14644,-8.32267 C 120,239.3326 130.5,237.50979 136,235.95998 c 5.5,-1.5498 12.25,-3.13783 15,-3.52895 2.75,-0.39111 5,-0.95485 5,-1.25275 0,-0.29789 2.15135,-7.58487 4.78078,-16.19328 8.49209,-27.80201 12.21334,-40.41629 21.13747,-71.65166 4.81891,-16.86667 11.23502,-39.185 14.25802,-49.596301 5.12803,-17.66103 5.74763,-23.07037 2.64253,-23.07037 -1.84887,0 -4.07048,6.908293 -16.72243,52.000001 -21.78975,77.65896 -20.80806,74.74393 -26.84794,79.72251 -7.5925,6.25838 -25.03916,14.82524 -36.10856,17.73044 -17.0947,4.48656 -33.410599,3.86724 -53.116765,-2.01622 -18.569242,-5.54403 -23.142662,-5.80284 -33.639754,-1.9037 -5.875424,2.18242 -9.864152,5.04363 -16.716684,11.99127 -4.95,5.0187 -9.0000001,10.02884 -9.0000001,11.13364 0,1.75174 5.9276921,2.00299 46.3333351,1.96383 25.483334,-0.0247 52.333338,-0.59969 59.666668,-1.27777 z M 252.69513,104.63708 c 12.18267,-3.48651 15.77304,-7.895503 9.63821,-11.835773 -10.19296,-6.546726 -36.19849,-1.77301 -41.19436,7.561863 -1.2556,2.3461 -0.98698,3.2037 1.68353,5.375 2.69471,2.19098 4.59991,2.47691 12.53928,1.88189 5.14899,-0.3859 12.94899,-1.72824 17.33334,-2.98298 z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * A ChatGPT dot's face (a soft scalloped blob with two closed, smiling eyes) as a line path on a 24×24 box, stroked
 * in the text colour: the Inbox's mark (inbox-thread/icons.tsx, host `cloud-dot`) and the site's (AgentMark.astro).
 */
export const CHATGPT_DOT_FACE_PATH = "M10.61 4.22A4.85 4.85 0 0 1 17.09 6.33A4.79 4.79 0 0 1 19.89 12.49A4.74 4.74 0 0 1 16.44 18.27A4.74 4.74 0 0 1 9.86 19.7A4.79 4.79 0 0 1 4.9 15.09A4.74 4.74 0 0 1 5.15 8.37A4.9 4.9 0 0 1 10.61 4.22ZM7.5 11.2Q9 9.7 10.5 11.2M13.5 10.4Q15 8.9 16.5 10.4";


export const GROK_BOT_CIRCLE_PATH ="M73.61 46A27.61 27.61 0 0 0 46 18.39A27.61 27.61 0 0 0 18.39 46A27.61 27.61 0 0 0 46 73.61A27.61 27.61 0 0 0 73.61 46Z";
export const GROK_BOT_EYES_PATH = "M39.06 53.42L39.44 53.2L39.76 52.94L39.98 52.72L40.18 52.49L40.41 52.13L40.61 51.73L40.74 51.32L40.83 50.91L40.86 50.51L40.85 50.1L40.81 48.87L40.79 48.05L40.77 46.81L40.76 45.98L40.77 44.74L40.78 43.92L40.81 42.69L40.84 41.87L40.85 41.46L40.81 41.05L40.73 40.65L40.59 40.24L40.53 40.09L40.4 39.84L40.16 39.48L39.97 39.25L39.75 39.03L39.42 38.77L39.18 38.63L39.04 38.55L38.66 38.39L38.28 38.29L37.89 38.24L37.5 38.23L37.12 38.27L36.72 38.36L36.33 38.5L35.93 38.7L35.72 38.83L35.44 39.04L35.12 39.34L35.03 39.44L34.86 39.64L34.72 39.85L34.48 40.25L34.26 40.77L34.18 41.06L34.11 41.47L34.07 41.88L34.02 43.11L33.99 43.93L33.97 45.17L33.97 45.99L33.98 47.23L34 48.06L34.04 49.29L34.08 50.11L34.12 50.52L34.19 50.92L34.32 51.33L34.49 51.74L34.72 52.12L34.88 52.35L35.14 52.65L35.54 53.02L35.74 53.16L35.95 53.29L36.35 53.49L36.74 53.62L37.13 53.71L37.52 53.75L37.91 53.74L38.3 53.69L38.68 53.58L39.06 53.42ZM52.56 53.22L52.94 53.44L53.32 53.6L53.7 53.71L54.09 53.76L54.48 53.77L54.87 53.73L55.26 53.65L55.65 53.51L56.05 53.31L56.26 53.18L56.46 53.04L56.86 52.67L57.12 52.37L57.28 52.14L57.51 51.76L57.68 51.35L57.81 50.95L57.88 50.54L57.92 50.13L57.96 49.31L58 48.08L58.02 47.25L58.03 46.02L58.03 45.19L58.01 43.95L57.98 43.13L57.93 41.9L57.89 41.49L57.82 41.09L57.74 40.79L57.52 40.27L57.28 39.87L57.14 39.66L56.97 39.46L56.88 39.36L56.56 39.06L56.28 38.85L56.07 38.72L55.67 38.52L55.28 38.38L54.88 38.29L54.49 38.25L54.11 38.26L53.72 38.31L53.34 38.42L52.96 38.57L52.82 38.65L52.58 38.8L52.25 39.05L52.03 39.27L51.84 39.51L51.6 39.86L51.47 40.11L51.41 40.26L51.27 40.67L51.19 41.08L51.15 41.48L51.16 41.89L51.19 42.71L51.22 43.94L51.23 44.77L51.24 46.01L51.23 46.83L51.21 48.07L51.19 48.89L51.15 50.12L51.14 50.53L51.17 50.94L51.26 51.34L51.39 51.75L51.59 52.16L51.82 52.51L52.02 52.75L52.24 52.97L52.56 53.22Z";
export function GrokBotIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="16 16 60 60" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path className="ib-gk-body" d={GROK_BOT_CIRCLE_PATH} fill="#0b0b0c" />
      <path className="ib-gk-eyes" d={GROK_BOT_EYES_PATH} fill="#fff" />
    </svg>
  );
}

// Mistral Vibe: Mistral's pixel M, traced cell for cell from Vibe's 64 px icon (an 8 px grid). Its own five colours
// in every theme; the viewBox crops the icon's padding. The site's agents pages draw the same cells (AgentMark.astro).
export const VIBE_MARK_CELLS: readonly { fill: string; d: string }[] = [
  { fill: '#FFAF00', d: 'M12 12H20V20H12ZM44 12H52V20H44Z' },
  { fill: '#FF8205', d: 'M12 20H28V28H12ZM36 20H52V28H36Z' },
  { fill: '#FA500F', d: 'M12 28H52V36H12Z' },
  { fill: '#E10500', d: 'M12 36H20V44H12ZM28 36H36V44H28ZM44 36H52V44H44Z' },
  { fill: '#C4001D', d: 'M4 44H28V52H4ZM36 44H60V52H36Z' },
];

export function VibeIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="4 4 56 56" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" shapeRendering="crispEdges" data-mark="mistral-vibe">
      {VIBE_MARK_CELLS.map((c) => <path key={c.fill} fill={c.fill} d={c.d} />)}
    </svg>
  );
}

export function MuseIcon({ className }: { className?: string }) {
  const id = `muse-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg viewBox="0 0 100 100" className={className} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" data-mark="muse">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" {...MUSE_MARK_GRADIENT}>
          {MUSE_MARK_STOPS.map((s) => <stop key={s.offset} offset={s.offset} stopColor={s.color} />)}
        </linearGradient>
      </defs>
      <path d={MUSE_MARK_PATH} fill={`url(#${id})`} stroke="none" />
    </svg>
  );
}
