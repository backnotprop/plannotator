# Reads of a linked computer's sessions, December 22

Two linked test Inboxes on one cloud machine: the other one on v0.29.33 with 45 coordinator workers and three ordinary sessions, so its 40 listed agents leave the three out. One real window open here for a minute while agents write. Five runs of main `b4b2d16f7a` and five of the branch: two in the order branch, main, main, branch, then three pairs, main first.

| | main | branch |
|---|---:|---:|
| List reads in the minute | 43, 42, 41, 43, 43 | 43, 43, 43, 43, 43 |
| `m/<machine>/sessions` reads in the minute | 41, 42, 41, 41, 40 | 2, 2, 2, 3, 2 |
| A turn starts or ends there → shown here, median of 8, s | 4.8, 5.1, 5.5, 5.5, 5.7 | 4.9, 6.0, 5.4, 5.8, 6.0 |
| Such reads over those eight turns | 9, 10, 9, 9, 9 | 9, 8, 8, 8, 8 |

Most of a turn's time is the 5 s this Inbox gathers that computer's `deliveries` for. Both sides got slower from run to run and the branch mostly ran second; a difference of 0.2 s is within what these runs can tell apart, so they do not rule one out.

The three sessions leave the sidebar while that computer is away and are back after it, on both.

The caller, from the request's own stack: `useOlderLinkedAgents`, whose effect ran for every new `groups` object, and a poll's `last_seen_at` makes one at almost every list read.
