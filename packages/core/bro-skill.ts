export interface BroSkillText {
  name: string;
  description: string;
  body: string;
}

// The maintainer's own /bro skill, word for word (pinned in bro-skill.test.ts).
const BODY = 'Restate your last message. Stop using jargon and speak coherently. State it more simply and concisely, like one human talking to another.';

export const BRO_SKILL: BroSkillText = {
  name: 'bro',
  description: 'Restate the last message in plain human language, with no jargon.',
  body: BODY,
};

export function broSkill(name: string): BroSkillText | undefined {
  return name === BRO_SKILL.name ? BRO_SKILL : undefined;
}
