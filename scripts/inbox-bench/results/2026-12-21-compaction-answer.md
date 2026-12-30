# A big project's compaction answer, cut short

The compaction child wrote its answer and exited at once; what the pipe had not taken was lost, the Inbox logged `compact_failed`, and the project was not tried again until it grew by a quarter or the Inbox restarted. The answer lists where every kept line moved: 1.06 MB for a project of about 160 MB.

Whole answers out of 8, the same project each time, the reader up to 500 ms late, load 7 to 8:

| | main | this branch |
|---|---|---|
| from source, first round | 0 of 8 | 8 of 8 |
| from source, second round | 2 of 8 | not finished |
| compiled binary | 3 of 8 | 8 of 8 |
