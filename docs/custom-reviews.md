# Custom Reviews

A custom review is an Agent Skill. Point Plannotator at a skill and it runs the
review using that skill's instructions. The skill becomes the review. The
default review instructions are not added, and findings come back the same way.

## Turn one on

You already keep skills in your global folders (`~/.claude/skills`,
`~/.codex/skills`, `~/.agents/skills`). List the ones you want as reviews in
`~/.plannotator/review-skills.json`:

```json
{ "version": 1, "enabled": ["security-review", "api-contracts"] }
```

The names are the skill folder names, or `plugin:skill` for a skill that came
with a plugin (see below). Run a code review, pick the skill, run it.
Findings come back the way they do today.

No `review-skills.json`? You get the default review, unchanged.

## How it works

Plannotator reads the skill's `SKILL.md` body at launch and uses it as the
review prompt. The skill defines the review; the default review prompt is
dropped, and the user message is trimmed to the git or PR context the agent
needs to find the changes. The read is live. Edit the skill the normal way and
the next review picks it up. Nothing is copied.

Some skills carry `references/`, `scripts/`, or `assets/`. For those, Plannotator
tells the agent where the skill folder is, and the agent opens those files on
demand from where they already live.

## What counts as a skill

A skill in one of your global folders is named by its folder name. So is a
skill Claude Code synced from claude.ai (`~/.claude/skills/synced/<account>/`).

Skills from plugins you installed and enabled for your user are listed too.
A Claude Code or Codex plugin's skill, or a Qwen Code extension's, is named
`plugin:skill`, for example `github:pr-comments`. A Gemini CLI extension's
skill, and a skill in a folder your OpenCode config lists, keep their folder
name. A plugin you turned off, or installed for one project, is not listed.

The instructions are the `SKILL.md` body with the leading frontmatter block
stripped off. Plannotator does not read the frontmatter: no `name`, no
`description`, no YAML.

## Skills checked into the repo

When you review your own changes (uncommitted work, a local branch, another
worktree), the skills in the working tree under review are listed too:
`.claude/skills/` and `.agents/skills/` at the top of the repo. They are named
by their folder name and labelled `repo` in the picker. Enable one from the
picker; it is enabled for that repo only, in every worktree of the same clone.
Another repo with a skill of the same name starts with it off. The picker
records it under the clone's folder in `review-skills.json`:

```json
{
  "version": 1,
  "enabled": ["security-review"],
  "repos": { "/Users/you/code/shop": ["pr-review"] }
}
```

If one of your own skills has the same name, both are listed, each saying
where it comes from, and you enable each on its own. In the review dropdown
each skill carries the same tag as in the picker: `repo` for the repo's, the
harness folder (`claude`, `codex`, ...) for yours.

An older Plannotator does not know `repos`: if it enables a skill, it writes the
file again without it, and the repo skills you enabled are off until you enable
them again. This happens when two installs of different versions share one data
folder, for example a CLI and a Pi extension.

A pull request lists none of the repo's skills, so a pull request cannot change
the instructions it is reviewed with. Neither does a plugin installed for one
project.

## Coming from JSON profiles

The old `~/.plannotator/reviews/*.json` profiles are gone. To move one over: put
its instructions text in a `SKILL.md` under a global skill folder, then add that
skill's name to `~/.plannotator/review-skills.json`.
