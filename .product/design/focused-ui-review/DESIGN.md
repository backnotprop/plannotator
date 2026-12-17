# Focused UI review

**Why.** You picked a design for the coordinator's input box from pictures. It was built (#5570). Hours later a cleanup took part of it out (#5653) because nothing that checks a release knew you had approved it. This design makes your yes a fact the Inbox keeps, shows you screens running instead of only pictures, and stops an approved screen from going back quietly.

Nothing below is merged. The live card (part 2) exists as a prototype on a local prototype branch (`proto/live-card`), not pushed.

## 1. The approval record

One entry per visible change:

| Field | What it holds |
| --- | --- |
| Where | The screen and the states shown: "Coordinator chat, input box: empty, long text, a picture, phone" |
| What you saw | Each picture or live state, and how it was made: **drawn**, or **real build at a commit** |
| What it covers | A short list of what those pictures show, so a yes is never stretched to a PR title |
| Your answer | Your own words and the message they are in. If an agent only passed it on, it says **relayed** |
| Replaces | An earlier entry this one overrides (an evening "no" replaces the morning's yes) |
| Built by | The commits and pull requests that make it, either or both: a commit pushed straight to main counts the same as a PR. One can carry several changes; one change can take several |
| Shipped in | The commit that carries it on main, and the release that first includes that commit |
| Status | asked for → approved as a picture → built → seen running → shipped |

Side states: **differs** (the build no longer matches), **taken back**, **out for a fault** (data lost, sent twice or people stuck: it may come out at once with a reason, you are told within the hour, and it stays open until it is put back).

Silence, a skip and an unanswered card are never a yes. A yes to an idea is not a yes to how it looks.

**How it gets written.** By itself, from what you already do: picking a picture on a question card, Approve or Looks good in Review, a yes on a Before/After card. Threads already list their PRs, and the agent names the commits it pushed. You fill in nothing. A yes you give in a chat is added by the coordinator, marked relayed, with your quote.

**Where it lives.** In the Inbox store, on the computer that owns the thread, like Review's marks today. Linked computers read them joined and send changes to the owner, so it works the same on every computer and the phone. Approved pictures are kept: storage cleanup never removes them.

**How agents and checks read it** (commands only, no new words in the tool every agent reads):

- `plannotator inbox approvals list | show <id>`
- `plannotator inbox approvals check --pr 5705`, `check --commit <sha>` and `check --range v0.29.37..v0.29.38` answer three lists. A range is judged commit by commit, so a push with no PR is checked like any other:
  1. visible changes with **no approval**,
  2. approved screens that now **differ**, with both pictures and what differs,
  3. approved things this **takes back** (also by hiding it or switching it off).
- `plannotator inbox approvals export` writes a small file for the release check on GitHub, which cannot reach your Inbox: ids, PR numbers, commit ids, picture hashes and verdicts. Never your words or pictures, because the repository is public.

To know which screens a PR touches, the repository keeps a short map of screen → files. A change in shared styles or a shared part counts for every screen that uses it. The map starts with the five screens you approve most (list, thread, question card, coordinator chat, Decide), and a file it does not know is reported as "I don't know which screen this belongs to", never passed over in silence.

**"Differs" is only claimed when it can be shown.** A real-build approval is compared pixel by pixel: the same recorded states, drawn again at the new commit. A drawn approval cannot be compared that way (a drawing can have brighter text than the app ever draws), so an agent checks it against the "what it covers" list and you see both.

## 2. Focused review in Review

The Review card draws the real screen from the branch's build instead of a picture:

- **States** to switch: empty, long text, answer waiting, a picture.
- **Computer / Phone**, **Dark / Light**.
- **Live / Approved / Side by side.** Each state shows the picture you approved for it, or says nothing was approved for it.
- A still picture shows while the live screen loads, so nothing flashes blank.
- **Approve** and **Comment**. Later: point at a thing in the live screen and comment on it (attached pages can already do this).

**How a preview is made.** A job on boat builds the branch's window, runs a test Inbox with made-up data, records what the window reads in each state, and packs window and recording into one file under 8 MB. The agent attaches it like any page. It runs walled off in a frame: no network, no access to your Inbox, nothing is sent from it. Your own data never goes in. Each screen needs one small script that sets up its states.

**When it falls back to pictures.** The card keeps the pictures, and uses them when:

- the screen needs something left out of the file to keep it small (diagrams, the code view, films),
- it cannot be replayed (what happens after Send, voice, terminals, a phone's keyboard, the desktop app's frame),
- nobody has written the states for that screen yet, or the preview fails to draw.

## 3. Warnings before shipping

| When | Who runs the check | What happens |
| --- | --- | --- |
| Before a merge or a push to main | the coordinator, or ops | Lists 1–3. You hear about 2 and 3 with both pictures |
| Before pinning a release | ops | Same, over the whole range |
| The release itself | the release check on GitHub | **Only list 3 stops it.** Lists 1 and 2 never block on their own |

A missing or old export file never blocks a release; the check says so loudly and carries on. A removal is judged by what disappears from the screen, not by the word "revert": #5653 was an ordinary PR with a harmless title. PR checks and merges are not slowed.

## 4. Your preferences become checks

Repeated answers already become your rules. A rule can also carry a check an agent runs on the preview **before** it shows you anything:

| Rule | Check |
| --- | --- |
| Open/close arrows at the right end | No arrow sits left of its line's words |
| Computer first, about 1900 wide, sidebar closed | Pictures sent to you have that size |
| No stacked header rows | The page has one header row |
| My own theme | Pictures are drawn with it |

A failed check goes back to the agent to fix, not to you. Nothing new appears on any screen: Settings still lists your rules, each with an ×.

## First test

Run the check on v0.29.37..v0.29.38. Right answer: #5653 is in list 3, and the tip from #4827 is "asked for, look not seen". Ops has offered to judge it.

## Build order

1. The record, written from picks and Approve, and `approvals check --pr/--range` answering one thing: which approvals name a screen this change touches, newest answer each. No picture comparison. Ops uses it by hand before every release and every removal.
2. Fill it from the start: the coordinator's hand-kept approvals list and the question cards answered since about December 1. Your words stay in the Inbox; an entry only links them. Without this the record is blind to exactly what is at risk now.
3. The export, and ops adds list 3 to the release check.
4. Later, once the record has proved itself: picture comparison, the live card and the preview job (coordinator chat first), then rule checks.

## What the prototype does and does not do

It does: draw the coordinator's input box live in a real Review card, in four states, computer and phone, dark and light, beside the pictures of the design (redrawn with made-up words).

It does not yet: show the still picture first, keep an approval record (Approve writes today's Looks good mark), compare builds, or work for any screen other than the coordinator chat. Its preview file leaves parts of the window out.

## Decided (say if not; each is easy to change)

1. **The card opens on the live screen.** The approved picture is one click away.
2. **Only taking back something you approved stops a release.** Anything you have not seen is listed for you and ships.
3. **A change you never opened ships as "not seen".** It is protected from being taken back the same way an approved one is, and it never asks or nags.

**What "taking back" means.** An approved screen changes or disappears and nothing you said replaces that approval. A redesign you asked for replaces the old entry, so it stops nothing. When a release does stop, the coordinator shows you both pictures; it clears when you say the new one is fine, or the old one is put back, or it was taken out for a fault (see above).
