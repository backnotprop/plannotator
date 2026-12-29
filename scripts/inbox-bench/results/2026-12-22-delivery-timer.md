# The delivery timer with several hundred started agents, December 22

`scripts/inbox-perf/delivery-timer.ts` (its README section says how to run it): 423 agents the Inbox started, most ended long ago, 24 live, 43 threads of 300 messages or more, about 30 threads with answered permission questions. Bun 1.4.5, a Mac in ordinary use (load average 3 to 15), 15 s warm-up, one window listening. ms a run of `timer:delivery`, from the health answer's `timers`; main `96682f2322`.

Quiet, 150 s a run, branch and main in turn:

| | main | branch |
|---|---:|---:|
| `launch-signature` | 14.7, 12.3 | 1.5, 1.9 |
| `launch-sweep` | 8.1, 6.8 | 1.0, 1.3 |
| both | 22.8, 19.1 | 2.5, 3.2 |

Short runs (40 s, interleaved) read higher on both sides and move more: main 18.8 to 27.3, branch 2.6 to 4.1 (six pairs). With an agent writing once a second, 40 s: main 18.2 to 24.1 (three runs), branch 2.5 to 4.4 (four runs).

## What it was

- For every launch in Rex, the signature listed every launch twice (their panes, and those not connected yet) and read config.json's stat two or three times, to learn that Rex says nothing of an agent that ended. About 60% of the signature.
- When the person last answered a permission question was read from the whole thread, message by message, for each launch whose thread ever had one: once in the signature and once in the sweep. A thread that had left memory was read from its file for it.
- A busy Claude Code session's transcript end was read and parsed again on every write, only to know whether a call is open, which counts only after ten quiet minutes. Its stat was taken by each of up to four looks a second.
- Each host filtered every launch for its own, several times a pass, and looked for each session in Claude Code's list anew.

## Same results

The old and new engine side by side on two copies of one made-up Inbox (36 launches, Claude Code, Codex and Pi, a stand-in `claude`), through random changes and clock steps of 1 s to 2 h: signature, every run line, every thread's messages and questions, the `claude` calls made and the count of host reads were equal after each of 1,600 steps on the final code (four seeds), and 5,000 more on it before the last small change. Three deliberate faults (launches kept past a change, the answer time kept past a change, the quiet limit moved) were each caught.
