/**
 * `/canvas`: the person asks the agent for a drawing on the thread's canvas (inbox-canvas.md). The words are the
 * owner's, approved 2026-11-26 (the agent need not find the thread; nothing says what to draw). Unlike the other
 * built-ins its text names the thread the reply is sent in, so it is a function of that thread's id.
 */
export const CANVAS_SKILL = {
  name: 'canvas',
  description: 'Draw what would help with what you are discussing.',
} as const;

/** The skill's text for the thread `threadId` (the one the reply goes to). */
export function canvasSkillBody(threadId: string): string {
  return `# Canvas

The person asked for a canvas on this thread. Draw what would help with what you are discussing.
1. Read this thread's canvas: \`plannotator inbox canvas ${threadId}\`. Note the rev.
2. Draw with: \`plannotator inbox canvas ${threadId} --base <rev> --do '<json list>'\`. \`plannotator inbox canvas --help\` lists what you can add, mermaid diagrams included.
3. If the canvas already holds something, keep it and add beside it.
4. Tell the person in one line that the canvas is ready.
`;
}

/** `/canvas`'s text for that thread; undefined for another name, or with no thread to name. */
export function canvasSkill(name: string, threadId: string | undefined): { body: string } | undefined {
  return name === CANVAS_SKILL.name && threadId ? { body: canvasSkillBody(threadId) } : undefined;
}
