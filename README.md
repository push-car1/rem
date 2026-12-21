# REM — Regression Evolution Machine

_Software that dreams. Code that wakes up stronger._

## Problem and solution

A linter reports a Markdown error, but the real problem is a malformed YAML configuration. How do you prove the fix still works when both errors occur together? REM replays [markdownlint-cli](https://github.com/igorshubovych/markdownlint-cli) regression #689, tests a related case against pinned revisions, and shows exactly which assertions changed. A maintainer can decide whether to keep the regression test without trusting a generated narrative or rerunning every experiment.

## Key features

- **Isolated regression tests.** Rootless Podman workers run offline against the historical parent, upstream fix, pinned snapshot and a candidate adapted from the upstream repair.
- **Durable recovery.** Omega checkpoints record workflow progress. A SQLite ledger records individual experiments so a restarted controller can skip acknowledged work even within an unfinished stage.
- **Dream Receipts.** Each receipt connects the tested revisions, assertions, exit codes and checkpoints to a decision. Dream Console presents the evidence and flags missing or inconsistent records.

## Architecture

The trial runs six deterministic roles in sequence. They are Omega tool steps, not six model sessions.

```mermaid
flowchart LR
  A[Archivist] --> B[Dreamer] --> C[Experimenter] --> D[Healer] --> E[Guardian] --> F[Narrator]
```

The Archivist verifies history. The Dreamer constructs the variation. The Experimenter runs it, the Healer proposes a historical candidate, and the Guardian checks that candidate and test integrity. The Narrator assembles the receipt.

## Verified results

| Check                      | Result                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------ |
| REM test suite             | 400 passing tests                                                                    |
| SonarQube Cloud            | **PASS** · Sonar way · main `662ec5b` · quality proof #27                            |
| Historical trial           | 12/15 assertions passed in 36.658 seconds; 7 Omega checkpoints                       |
| Podman recovery            | 11 experiments preserved, 4 completed after restart, none outstanding                |
| Unattended stability study | Six hours in one synthetic browser session; no missed or late observations           |
| Study coverage             | 37 observations, 6 functional assessments, 38 Omega checkpoints including completion |

All three failed assertions were on the historical parent. The upstream fix, pinned snapshot and historical candidate passed. The recovery proof used a separate disposable trial; it adds neither a second discovery nor another 15 assertions to the primary result.

## Quick start

From a trusted checkout on Linux, use a non-root account, Git, Node.js 22.18–22.x and npm. Tests require Python 3 with SQLite, OpenSSL and Bubblewrap with working unprivileged user and network namespaces. Check the [installation and isolation requirements](docs/OPERATIONS.md#install-and-check) first. Do not disable host protections.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
npm run rem -- doctor
```

For a standalone recovery demonstration without Podman or provider credentials, run:

```sh
node src/recovery.ts
```

It deliberately stops its own child after one committed effect, then resumes in a fresh process. Expect one effect and three checkpoints across two runs. This demo does not generate a trial receipt.

For the historical trial, follow the [supervised demonstration](docs/OPERATIONS.md#supervised-demonstration-no-inference) in order. It requires rootless Podman, cgroups v2 and initial downloads of the pinned image, Git history and dependencies.

## Morning Report

With the controller stopped, generate Dream Console from local records:

```sh
npm run rem -- morning
```

Open `.rem/morning.html` directly in a browser or read `.rem/morning.md`. Start with **Needs Your Attention**, then expand a receipt to compare assertions with exit codes. Keep both reports private. A fresh checkout lacks the original receipts and study files; generating a report does not launch work or populate it with example results.

## Evidence and limitations

Read the [public execution log](runs/night-shift.log) and [submission evidence](SUBMISSION_EVIDENCE.md) without running REM. The six-hour study monitored Dream Console, not the upstream repository. About 1.478 seconds inside the window were active UI testing; most time was passive observation. The final assessment ran just beyond the boundary.

The [SonarQube Cloud project](https://sonarcloud.io/dashboard?id=push-car1_rem) result covers `662ec5b`, not later revisions. REM reproduced a known defect without AI-generated repairs. These records do not establish hackathon eligibility. The [operations guide](docs/OPERATIONS.md) covers recovery, safety and optional authorization.

## Tools and AI disclosure

Tirion assisted implementation and supervised testing, including a [UTC midnight display fix](docs/OPERATIONS.md#development-case-utc-midnight-rollover). Omega orchestrates the workflows and saves checkpoints. SonarQube Cloud analyzes REM, not the historical target. ChatGPT supported project planning, engineering guidance, review and submission preparation.

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
