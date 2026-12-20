# Slow phone connection, December 15

The [initial comparison](2026-12-15-coverage.md) put a first visit at
the top of the list. This follow-up measures the first row, an ordinary
thread and a second page in the same visit.

## Method

One boat host ran three pairs of production builds, with the candidate
first in the middle pair. The base was `7d8e3b0fe4`. The candidate moved
Settings, Accounts, Board and Reviews into one file, imported at mount.
The server started preparing its Brotli copy alongside the entry. The
list, thread, Reply and Back stayed in the entry.

Use the [ordinary fixture](../README.md) with 1,000 threads, Projects off
and 20 messages per thread. Use Chromium touch emulation at 390 × 844,
native host CPU and a fresh browser context every visit. Set latency to
120 ms, download to 500,000 bytes/s and upload to 125,000 bytes/s.

Each build starts its own server. In order, repeat the visit immediately
and with 1.8 seconds of reading, then repeat both through the proxy code
path using a loopback forwarding header. This keeps the first local
visit sensitive to server startup. The proxy visits have a warm server.
Actual device CPU, a live proxy and tunnel setup are outside this test.

1. Time navigation through the first visible thread row plus one frame.
2. Tap the top unread row. Measure from pointer down through the first
   visible message plus one frame. Also measure from navigation through
   this message, including the driver's actionability checks and reading.
3. Tap Reply and wait for its field. After 400 ms go Back and wait for
   the list. After 300 ms navigate to Settings using its hash. Wait for a
   visible section link. After 250 ms tap General and wait for the page.

## Results

All times are ms, main → candidate. Each column is one action. These
durations overlap and should not be summed. The first row, tap to
message and Settings medians improved or held steady in all four cases.
The smaller changes are within a frame. Individual runs varied.

### Local, immediate

| Pair | First row | Tap to message | Navigation to message | Reply | Back | Settings | General |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 6191 → 5893 | 1120 → 887 | 7379 → 6853 | 60 → 59 | 48 → 32 | 50 → 42 | 34 → 34 |
| 2 | 6151 → 5913 | 1113 → 899 | 7335 → 6889 | 58 → 66 | 41 → 39 | 52 → 42 | 34 → 34 |
| 3 | 6159 → 5936 | 1123 → 1008 | 7346 → 7012 | 50 → 109 | 49 → 63 | 33 → 32 | 36 → 51 |
| Median | 6159 → 5913 | 1120 → 899 | 7346 → 6889 | 58 → 66 | 48 → 39 | 50 → 42 | 34 → 34 |

### Local, after reading

| Pair | First row | Tap to message | Navigation to message | Reply | Back | Settings | General |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 6020 → 5834 | 268 → 239 | 8129 → 7919 | 66 → 50 | 35 → 32 | 47 → 33 | 34 → 50 |
| 2 | 6008 → 5830 | 254 → 247 | 8101 → 7922 | 50 → 49 | 34 → 33 | 48 → 48 | 34 → 34 |
| 3 | 6026 → 5881 | 247 → 292 | 8124 → 8031 | 50 → 83 | 34 → 49 | 48 → 33 | 34 → 51 |
| Median | 6020 → 5834 | 254 → 247 | 8124 → 7922 | 50 → 50 | 34 → 33 | 48 → 33 | 34 → 50 |

### Proxy, immediate

| Pair | First row | Tap to message | Navigation to message | Reply | Back | Settings | General |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 6013 → 5846 | 670 → 553 | 6757 → 6467 | 67 → 66 | 31 → 47 | 49 → 34 | 34 → 34 |
| 2 | 6007 → 5830 | 696 → 522 | 6774 → 6420 | 66 → 49 | 31 → 46 | 50 → 34 | 34 → 34 |
| 3 | 6015 → 5896 | 676 → 528 | 6754 → 6499 | 49 → 65 | 36 → 39 | 29 → 40 | 34 → 51 |
| Median | 6013 → 5846 | 676 → 528 | 6757 → 6467 | 66 → 65 | 31 → 46 | 49 → 34 | 34 → 34 |

### Proxy, after reading

| Pair | First row | Tap to message | Navigation to message | Reply | Back | Settings | General |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 6030 → 5847 | 280 → 257 | 8161 → 7952 | 50 → 67 | 34 → 48 | 47 → 33 | 33 → 35 |
| 2 | 6011 → 5833 | 253 → 245 | 8102 → 7927 | 50 → 49 | 49 → 34 | 33 → 48 | 33 → 34 |
| 3 | 6015 → 5916 | 287 → 260 | 8153 → 8020 | 66 → 50 | 48 → 49 | 32 → 33 | 34 → 51 |
| Median | 6015 → 5847 | 280 → 257 | 8153 → 7952 | 50 → 50 | 48 → 48 | 33 → 33 | 33 → 35 |

## Where the wait went

On the first local visit the entry transferred 2,003,827 → 1,863,611
bytes in one paired trace. The new page file began downloading at
5,116 ms, before the list appeared at 5,893 ms. It transferred 149,549
bytes. The split changes when bytes are needed. It does not save the
whole 140 KB across a visit.

With the same split but no early compression, the first local request
got a 538,846-byte page file. Settings after Back took 32 → 449 ms at
the median. That version was discarded. A proxy already waits for a
compressed response. On a direct connection a cold server can send a
file plain while it prepares the first compressed copy.

The thread can open before the new file arrives. A separate compiled
browser test holds that download open through a thread tap, then verifies
that warm Settings appears without a loading frame. Opening a secondary
page directly before the download finishes still needs the file. The
window shows the page name, navigation and loading status in that case.
