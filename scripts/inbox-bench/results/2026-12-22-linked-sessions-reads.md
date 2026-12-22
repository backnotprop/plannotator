# Reads of a linked computer's sessions, December 22

Two linked test Inboxes on one cloud machine: the other one on v0.29.33 with 45 coordinator workers and three ordinary sessions, so its 40 listed agents leave the three out. One real window open here for a minute while agents write. Two runs of main `b4b2d16f7a` and two of the branch, in turn.

| | main | branch |
|---|---:|---:|
| List reads in the minute | 43, 42 | 43, 43 |
| `m/<machine>/sessions` reads in the minute | 41, 42 | 2, 2 |
| A turn starts or ends there → shown here, median of 8, ms | 4849, 5136 | 4890, 5975 |

Eight turns there: 9 and 10 such reads on main, 9 and 8 on the branch. The three sessions leave the sidebar while that computer is away and are back after it, on both.

The caller, from the request's own stack: `useOlderLinkedAgents`, whose effect ran for every new `groups` object, and a poll's `last_seen_at` makes one at almost every list read.
