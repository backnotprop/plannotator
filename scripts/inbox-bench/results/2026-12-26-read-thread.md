# Every form of read_thread, December 26

`scripts/inbox-perf/read-thread.ts` over `seed.ts --preset lopsided` (1,750 threads, 48,000 messages, one thread of 2,000 messages, about 850 open threads in one project), with the 100 longest open threads the most recent. One 4-CPU Linux machine, Bun 1.4.4: before, after, before again. Median ms (longest) of 8 calls before and 4 after, over HTTP; each form on an Inbox of its own.

| Form | Before | After | Same answer |
|---|---:|---:|---|
| short thread | 14 (19) | 9 (10) | yes |
| list, me | 39 (87) | 22 (38) | yes |
| list, me, stranger | 14 (21) | 11 (15) | yes |
| list, anyone | 94 (140) | 54 (81) | yes |
| list, anyone, no session | 91 (118) | 64 (85) | yes |
| list, anyone, limit 100 | 126 (176) | 120 (144) | yes |
| list, anyone, archived too, limit 100 | 135 (216) | 106 (122) | yes |
| list, anyone, archived too, no session, limit 100 | 134 (215) | 105 (139) | yes |
| after, no thread (refused) | 8 (22) | 7 (9) | yes |
| long thread, its writer | 62 (141) | 42 (70) | yes |
| long thread, stranger | 66 (92) | 38 (53) | yes |
| long thread, no session | 56 (76) | 32 (42) | yes |
| long thread, limit 100 | 76 (104) | 30 (47) | yes |
| long thread, after a message | 62 (83) | 28 (42) | yes |
| long thread, after a cursor | 54 (74) | 33 (37) | yes |
| long thread, after 0 | 85 (108) | 36 (41) | yes |
| long thread, message_id | 56 (72) | 37 (45) | yes |
| long thread, full, its writer | 492 (558) | 37 (54) | yes |
| long thread, full, stranger | 480 (560) | 42 (52) | yes |
| long thread, full, no session | 464 (608) | 52 (62) | yes |
| second longest, full | 85 (100) | 24 (28) | yes |
| priority list | 8 (18) | 10 (13) | yes |
| ghost thread, member | 12 (24) | 16 (25) | yes |
| ghost thread, stranger | 16 (22) | 38 (57) | yes |
| ghost thread, full | 14 (26) | 14 (28) | see below |
| swarm's own thread | 9 (12) | 8 (11) | yes |

`ghost thread, full` carries times of the run: its hash also differs between the two "before" runs.

**Cause.** In the profile, 97% of a full read of the long thread was `repliesRepeatedBy`. For each of the person's replies without a stored `repeats`, it read every question of the whole thread to find the ones that reply sent: replies × messages, on every read. It now starts from the index of the questions each reply sent (`questionsByReply`), as `answersHad` did already.

**Same result.** Over 1,756 replies of random picks, sends and take-backs (333 of them repeat an earlier answer), the old and the new code name the same replies in the same order, on Bun and on Node 24.
