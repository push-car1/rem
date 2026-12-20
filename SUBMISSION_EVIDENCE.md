# REM submission evidence

All times are UTC. These are three separate executions. **Only the synthetic browser monitor ran for six hours.** The historical trial and recovery proof did not run during that window. Their counts and durations are not added together.

## 2026-12-20 · Dream Console stability monitoring

**PASS for session stability** at REM revision `9713b19`. One network-isolated browser retained the same document. Omega scheduled 37 resource observations at ten-minute boundaries, including both endpoints. Six also checked UI state, interactions and layout. All 37 were on time, with no missed observations or recorded gaps. There was one renderer-set change and a clean shutdown.

- Session including setup and shutdown: **09:53:06.971–15:53:08.069**.
- Scheduled observation window: **09:53:07.576–15:53:07.576** (6 hours).
- Inside the window: 5:59:57.224 passive observation, 1.478 s functional testing, 0.753 s resource sampling and 0.545 s monitor overhead (rounded to milliseconds). The last assessment started after the end boundary; its work is not counted inside the window.
- Ten measured UI transitions: 21.15 ms median, 31.20 ms maximum. All were within 500 ms. These are browser rendering measurements, not model response times.
- **38 Omega checkpoints**: one per observation plus the finished checkpoint at **15:53:07.980**.

This was unattended monitoring after a supervised start, not six hours of active development, continuous regression testing, autonomous repair or inference. Sampling cannot establish what happened between readings.

### Recorded observation log · 2026-12-20 UTC

Times below are actual observation starts and corresponding Omega checkpoint creation times, not scheduled times. Memory is summed browser proportional set size (PSS). CPU is a percentage of one core, rounded to three decimals. A dash means no previous sample or no comparable process set, not zero CPU usage.

|   # | Start        | Checkpoint   | Checks         | PSS (KiB) | CPU (%) |
| --: | ------------ | ------------ | -------------- | --------: | ------: |
|   1 | 09:53:07.616 | 09:53:07.872 | Resources + UI |    373929 |       — |
|   2 | 10:03:07.679 | 10:03:07.702 | Resources      |    317411 |       — |
|   3 | 10:13:07.678 | 10:13:07.702 | Resources      |    317613 |   0.070 |
|   4 | 10:23:07.670 | 10:23:08.015 | Resources + UI |    317623 |   0.055 |
|   5 | 10:33:07.664 | 10:33:07.687 | Resources      |    327313 |   0.138 |
|   6 | 10:43:07.665 | 10:43:07.688 | Resources      |    327749 |   0.093 |
|   7 | 10:53:07.670 | 10:53:07.994 | Resources + UI |    327949 |   0.062 |
|   8 | 11:03:07.675 | 11:03:07.698 | Resources      |    330024 |   0.137 |
|   9 | 11:13:07.638 | 11:13:07.661 | Resources      |    329992 |   0.060 |
|  10 | 11:23:07.672 | 11:23:07.694 | Resources      |    330021 |   0.067 |
|  11 | 11:33:07.663 | 11:33:07.687 | Resources      |    330025 |   0.060 |
|  12 | 11:43:07.582 | 11:43:07.604 | Resources      |    330039 |   0.062 |
|  13 | 11:53:07.646 | 11:53:07.991 | Resources + UI |    330041 |   0.062 |
|  14 | 12:03:07.629 | 12:03:07.652 | Resources      |    332240 |   0.132 |
|  15 | 12:13:07.677 | 12:13:07.696 | Resources      |    332140 |   0.062 |
|  16 | 12:23:07.672 | 12:23:07.689 | Resources      |    332060 |   0.067 |
|  17 | 12:33:07.677 | 12:33:07.700 | Resources      |    332132 |   0.072 |
|  18 | 12:43:07.621 | 12:43:07.645 | Resources      |    332136 |   0.062 |
|  19 | 12:53:07.678 | 12:53:07.696 | Resources      |    331308 |   0.060 |
|  20 | 13:03:07.678 | 13:03:07.700 | Resources      |    331308 |   0.062 |
|  21 | 13:13:07.677 | 13:13:07.699 | Resources      |    331316 |   0.075 |
|  22 | 13:23:07.678 | 13:23:07.701 | Resources      |    331420 |   0.072 |
|  23 | 13:33:07.677 | 13:33:07.699 | Resources      |    331316 |   0.058 |
|  24 | 13:43:07.609 | 13:43:07.633 | Resources      |    331316 |   0.067 |
|  25 | 13:53:07.674 | 13:53:07.996 | Resources + UI |    331312 |   0.060 |
|  26 | 14:03:07.669 | 14:03:07.686 | Resources      |    333525 |   0.137 |
|  27 | 14:13:07.677 | 14:13:07.697 | Resources      |    333521 |   0.075 |
|  28 | 14:23:07.653 | 14:23:07.672 | Resources      |    332889 |   0.072 |
|  29 | 14:33:07.622 | 14:33:07.644 | Resources      |    332893 |   0.063 |
|  30 | 14:43:07.670 | 14:43:07.690 | Resources      |    332889 |   0.060 |
|  31 | 14:53:07.667 | 14:53:07.684 | Resources      |    332777 |   0.078 |
|  32 | 15:03:07.675 | 15:03:07.693 | Resources      |    332889 |   0.058 |
|  33 | 15:13:07.678 | 15:13:07.701 | Resources      |    332889 |   0.058 |
|  34 | 15:23:07.676 | 15:23:07.699 | Resources      |    332889 |   0.062 |
|  35 | 15:33:07.677 | 15:33:07.695 | Resources      |    332885 |   0.065 |
|  36 | 15:43:07.662 | 15:43:07.681 | Resources      |    332889 |   0.058 |
|  37 | 15:53:07.624 | 15:53:07.968 | Resources + UI |    332897 |   0.063 |

## 2026-12-18 · Primary historical trial

**12:55:38.213–12:56:14.871** · 36.658 s · **7 Omega checkpoints** · `PREVENTIVE_REGRESSION`

Six deterministic Omega roles tested markdownlint-cli regression #689. A lint error masked a malformed YAML configuration on the historical parent. The intervals below span the first through last worker observation for each input; they exclude controller setup and finalization.

| Input                | First start  | Last end     | Assertions passed |
| -------------------- | ------------ | ------------ | ----------------: |
| Historical parent    | 12:55:39.072 | 12:55:45.473 |               0/3 |
| Upstream fix         | 12:55:45.485 | 12:55:52.916 |               3/3 |
| Pinned snapshot      | 12:55:52.935 | 12:56:00.376 |               3/3 |
| Historical candidate | 12:56:00.409 | 12:56:14.849 |               6/6 |

**12/15 passed, 3 failed, 0 inconclusive.** All three failures were on the parent. This reproduces one known fix, not a new defect in the snapshot. The candidate was adapted from the upstream fix, not generated by a model. The older replay used a different harness and is excluded.

## 2026-12-18 · Supervised Podman interruption and recovery

**14:11:53.797–14:12:31.358** · separate disposable trial · **7 Omega checkpoints across 2 runs** · `PREVENTIVE_REGRESSION`

| UTC          | Recorded event                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 14:11:53.797 | Original trial started with a 180-second deadline.                                                                                                |
| 14:12:18.719 | Experiment 11 ended. After its result was committed, the first controller stopped by design via `SIGKILL`. Four checkpoints were already durable. |
| 14:12:21.671 | Experiment 12 began in the restored trial. This is the first new worker observation, not the exact restart time.                                  |
| 14:12:31.333 | Experiment 15 ended.                                                                                                                              |
| 14:12:31.343 | The Guardian checkpoint recorded the transition to the second Omega run.                                                                          |
| 14:12:31.358 | Trial completed under the original deadline with no outstanding reservations.                                                                     |

The saved Podman worker records retain the same first 11 workers in order, followed by exactly 4 new workers: 15 distinct starts in the same shift. The supervisor checked Podman start events during the proof. No completed experiment was repeated. This proves recovery of the historical trial, not recovery of the browser monitor or a second discovery. Inference and publication were blocked.

## Evidence boundaries

This is a sanitized extract, not a raw ledger or an independent attestation. The [study reader](src/night-shift.ts) reconciles the manifest, observations, screenshot digests and Omega checkpoints. The [Morning Report reader](src/morning-evidence.ts) checks trial receipts, ledger observations, checkpoints and the saved recovery proof. Private files, host paths, worker and session identifiers, and raw logs are omitted. A fresh checkout cannot revalidate these historical records without the originals. No target quality gate, live upstream state or new code repair is certified here.
