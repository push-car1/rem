# REM operations guide

[Project overview](../README.md) · [Submission evidence](../SUBMISSION_EVIDENCE.md) · [Public execution log](../runs/night-shift.log)

Run commands from the repository root, not from `docs/`. Choose the procedure you need; this guide is not a script to run top to bottom. Authorization, the live subscription proof, browser studies and the supervised Podman proof are separate opt-in operations.

- [Install and check](#install-and-check) · [Supervised demonstration](#supervised-demonstration-no-inference) · [Morning Report](#morning-report)
- [Offline workers](#offline-worker-probes) · [Replay](#historical-replay-markdownlint-cli-689) · [Trial and recovery](#supervised-offline-trial-and-recovery)
- [Synthetic QA](#local-morning-report-qa-separate-from-dream-receipts) · [Evidence privacy](#keeping-evidence-private) · [SonarQube Cloud](#sonarqube-cloud-setup)

REM reproduces a historical markdownlint-cli regression, tests a related case against a pinned snapshot and a historical repair, and turns verified Dream Receipts into a local Morning Report. Tirion assisted development and supervised testing of REM. At runtime, Omega coordinates six deterministic trial roles, not six model sessions. REM does not scan arbitrary repositories, schedule overnight development shifts, publish PRs or merge changes.

The [submission log](../SUBMISSION_EVIDENCE.md) can be reviewed without installing anything or opening private records. It separates the historical trial, the Podman recovery proof and the six-hour browser study. Only the browser monitor ran for six hours.

## What the release demonstrates

| Evidence                                           | What it establishes                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deterministic Omega regression experiments         | The recorded trial reproduced one historical fix. **12 of 15 assertions passed**; all three failures were on the historical parent. The fix, pinned snapshot and historical candidate passed. The trial took **36.658 s** and recorded **7 checkpoints**. This was not a new defect in the snapshot.                         |
| Verified Podman interruption and recovery          | A separate supervised proof stopped after 11 acknowledged experiments. Omega resumed from the checkpoint and ran the remaining four, leaving none outstanding. These are not 15 more primary checks or a second discovery.                                                                                                   |
| Tirion-assisted development and functional testing | Under supervision, Tirion helped reproduce and fix a UTC midnight display defect in REM itself. The [development case](#development-case-utc-midnight-rollover) uses synthetic timestamps, not an Omega experiment or a Dream Receipt.                                                                                       |
| Synthetic browser monitoring                       | One Dream Console session was observed for six hours: **37/37** resource observations, **6/6** functional assessments and **38 Omega checkpoints** including completion. No observations were missed or late. About **1.478 s** inside the window was functional testing; the final assessment ran just beyond the boundary. |
| Live provider connectivity                         | A separate supervised request recorded HTTP 200 and `UNCERTAIN`. Completion and usage were not verified. Treat its reservation as occupied; do not retry. This is historical context, not a live account check.                                                                                                              |
| Autonomous overnight development                   | **Not implemented.** The monitoring window was mostly passive observation, not six hours of active coding, regression discovery, repair or inference.                                                                                                                                                                        |

These are the release results, not defaults for a new checkout. The Morning Report computes local totals from verified primary receipts only. It lists recovery evidence separately and labels project history outside those totals. The older replay used a different harness and was excluded from the release totals.

## Install and check

Run from the root of a trusted checkout as a non-root Linux user. Use Node **22.18 or later within 22.x** (tested with 22.23.1), npm and the locked development dependencies. Tests and coverage require `/usr/bin/python3` with SQLite, `/usr/bin/openssl` and `/usr/bin/bwrap` with working unprivileged user and network namespaces and support for disabling nested user namespaces. Do not weaken host protections to make the tests pass.

Installation needs npm registry access or a populated cache. The checks below need no provider account, Tirion binary or Podman worker. They do not launch the browser study or the supervised Podman proof. The optional authorization and subscription sections are not setup steps for reproducing the offline trial.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run format:check
npm test
npm run coverage
npm run rem -- doctor
```

`doctor` opens or creates `.rem/controller.sqlite`. Check that `omegaExports` and `sqlite` are `functional`. The executable checks only search `PATH`; they don't test isolation. Blocked inference, publication and SonarCloud are expected. Coverage runs the tests again and writes `coverage/lcov.info`.

## Local Morning Report QA (separate from Dream Receipts)

**Optional short calibration, only after separate approval.** Both QA commands below require the installed dependencies, a Git checkout with a commit, `/usr/bin/git` and a non-root interactive Linux terminal. For browser measurements, install Chromium or Chrome at `/usr/bin/chromium`, `/usr/bin/chromium-browser` or `/usr/bin/google-chrome`. From the checkout root, run the approved calibration once:

```sh
node src/morning-qa.ts --supervised-calibration
```

Omega runs a fixed sequence of local checks on synthetic fixtures: duration formatting, year-end and leap-day UTC labels, proof-name ordering, filtering, keyboard selection and responsive layout. Filter and focus checks exercise the actual control script in a minimal DOM fixture, not a screen reader. The layout check measures the generated page in 1280 px and 390 px frames using a temporary, isolated headless Chromium or Chrome profile. No installation or download is attempted. If no supported local browser is available or the measurement cannot be collected, the result is **INCONCLUSIVE**, not a layout pass.

The command prints a fresh `~/.rem-qa/run-*` directory under the OS account's home. The home must belong to the user and must not be group- or world-writable. QA directories are owner-only (`0700`), with separate `layout-*` browser scratch directories removed after measurement. QA evidence files are private (`0600`). Read `summary.md` for expected and observed results. `manifest.json` identifies the Git HEAD, fixture digest and planned steps. `results.jsonl` records UTC times, elapsed milliseconds and the Omega checkpoint for each acknowledged check; `checkpoints.jsonl` contains the actual workflow snapshots. Fixture dates are not run timestamps. Exit 0 requires all checks to pass. A missing summary means the run did not finish; do not count incomplete steps. These retained QA results are outside `.rem/` and never enter the Morning Report or inference accounting. There is no schedule, retry, resume or extended mode.

### Dream Console session stability (synthetic only)

Only after separate approval, run the **short instrument calibration** from an interactive, non-root Linux terminal:

```sh
node src/morning-stability.ts --supervised-calibration
```

This separate Omega workflow uses one fresh headless Chromium/Chrome session over a private pipe. It requires `/usr/bin/unshare` with unprivileged user and network namespaces, reads browser process measurements from Linux `/proc`, and keeps the browser sandbox enabled. No network access, external page, existing browser profile, production receipt, or inference account is needed. Unsupported hosts must not bypass isolation. Leave the terminal open; Ctrl+C cancels the session.

The 20-second calibration schedules five observations at five-second intervals. At 0, 10 and 20 seconds it checks the synthetic report's retained filters, selected agent, theme, expanded evidence, metrics and layout **before** changing anything. After inactivity it measures agent transitions to the next rendered state (two animation frames after DOM input), changes the frame from 1440 × 900 to 390 × 844 and back, and checks restoration. Latency excludes protocol transport, not a hardware input-to-display measurement. The final observation starts at the window boundary and is accounted separately. Calibration is **not six-hour evidence**.

The separate `--supervised-six-hours` mode requires its own operator approval before use. It has 37 fixed ten-minute boundaries, with active checks at 0, 30, 60, 120, 240 and 360 minutes. Neither mode restarts the browser, backfills missed measurements, retries or resumes. Late means more than 500 ms behind schedule for calibration or 60 s for the study; a whole interval overdue is missed. Gaps and missing samples prevent a pass. The measured session must retain its document, match expected UI states, close cleanly and reconcile every observation with its Omega checkpoint. At least 95% of measured agent interactions must take at most 500 ms, none over 2 s. Sustained memory growth (>25% and >50 MiB above the initial reading) or a median latency regression (>2× and ≥100 ms with enough samples) requires investigation, not an automatic leak diagnosis.

Evidence is private in a new `~/.rem-qa/stability-*` directory. `manifest.json` records HEAD, fixture and page hashes, browser identity and setup readings. `observations.jsonl` includes UTC timestamps, schedule offsets, resource samples, UI observations, latency and PNG references. `checkpoints.jsonl` contains synchronous Omega snapshots. `summary.md`, `summary.json` and `errors.jsonl` report outcome, unavailable measurements and accounting. Only a reconciled **PASS** exits zero. An interrupted run without a summary is incomplete. Idle time, monitor overhead, gaps, active checks, resource measurements and work beyond the window are distinct; do not count observation as active testing.

Memory is summed across browser-reported processes using PSS where available, otherwise RSS (which can double-count shared pages). CPU is a one-core percentage between comparable process sets. Nulls indicate unavailable measurements, not zero. The monitor stops on sampled memory above 1.5 GiB, two successive CPU intervals above 25%, resource sampling beyond 10 s or an observation beyond 60 s. Evidence writes are bounded to 100 MiB. These are measurement limits, not host-wide resource controls.

## Keeping evidence private

Keep `.rem/` and `~/.rem-qa/` private. Git ignores `.rem-qa/` and `rem-evidence/` directories at any depth as a safeguard against accidental copies, including manifests, summaries, screenshots and execution records. Ignore rules do not protect files already tracked or deliberately force-added. Share the [sanitized submission log](../SUBMISSION_EVIDENCE.md), not raw evidence, local reports, credential stores or archives.

## Supervised demonstration (no inference)

- **Existing evidence:** Stop the controller and run `npm run rem -- morning`. Open `.rem/morning.html` and review **Needs Your Attention** before presenting results. Keep the local Git inputs and private receipts in place. A fresh clone includes the sanitized submission documents, not the private receipts or study files needed to populate the report.
- **Fresh demonstration:** Complete **Install and check** (including `doctor`), then follow **Offline worker probes** (Tirion optional), **Historical replay** and **Supervised offline trial and recovery**, in that order. Stop on any failed setup step. After the trial exits, generate the Morning Report. Setup downloads the image, repository and pinned dependencies; target execution is offline.
- **Recovery:** The separate supervised Podman proof below requires its own approval. For a standalone checkpoint demonstration without Podman, use:

```sh
node src/recovery.ts
```

The recovery command deliberately kills **its own child process** after a committed SQLite effect. It resumes a deterministic Omega graph in a fresh process. Look for a single `receive`, a reconciled `verify`, one effect and three checkpoints across two run IDs. Private experiment state lives in `.rem/` (owner only). Do not publish the state, raw logs, dependency cache or worker image. A running or uncertain reservation requires reconciliation; do not delete the database to clear a limit.

## Optional REM authorization (no inference)

**Only after separate approval**, from a trusted checkout on a private, non-root Linux desktop with Node 22.18–22.x, `/usr/bin/xdg-open`, a trusted system browser and `/usr/bin/secret-tool` connected to a persistent unlocked Secret Service keyring:

```sh
node src/auth.ts register
```

Use `register` only for a **new** registration. All authorization commands except `status` prompt for `yes`; confirm only the intended operation and account. Continue with ChatGPT in the browser, verify the REM app name, personal account and workspace, and review identity, offline access and plan usage consent. The callback is on `127.0.0.1` for up to five minutes. Never paste a code, callback, authorization URL or token into a terminal, issue or transcript. The command doesn't read Tirion accounts, call a model, buy credits or authorize spending. Keep credit usage and reload disabled. Review REM's app limit in [ChatGPT Usage](https://chatgpt.com/settings/usage) before considering a separate inference proof. `AUTHORIZED` means validated identity and granted scopes only, not confirmation of spending controls or current server-side eligibility.

- `node src/auth.ts status` reports local account numbers and grant states without network requests. Keep track of which number corresponds to each registration.
- `node src/auth.ts login 1` signs in again to saved account 1, reusing its client and installation ID. `PLAN_DISABLED` requires separate consent; there is no API-key fallback.
- `UNVERIFIED` means REM retained the issued client ID after a valid callback, before acknowledging it or exchanging the code. No verified identity or tokens are present. Renewal, credential use and disconnection are blocked. After review and separate approval, use `login` with that account number for a **fresh** browser flow, never the old code or another registration. A failed returning sign-in does not replace a previously verified account.
- `node src/auth.ts renew 1` explicitly renews an expired session once. `UNCERTAIN` means do not replay the refresh; check the account and use a fresh interactive sign-in. `REAUTHORIZE` means a verified account's refresh credentials were rejected. Use `login` with the saved account number for a fresh browser sign-in, not another registration.
- `node src/auth.ts disconnect 1` attempts remote revocation, clears local credentials and retains the mapping. If remote revocation is unconfirmed, disconnect REM in ChatGPT Settings. A local sign-out doesn't delete the registered client.

Failures report only a [fixed diagnostic code](../src/auth-error.ts), never claim values or provider responses. `SIGNING_KEY_*` identifies key selection or key material problems; `SIGNING_KEYS_UNAVAILABLE` means the key set could not be obtained. `ID_TOKEN_*` distinguishes token format, header, signature and individual claim checks. `ACCOUNT_*_MISMATCH` means an existing registration did not match. Share only the code when troubleshooting.

REM checks the exact issuer and trusts only the issued client ID, whether `aud` is a string or a one-element array. An optional `azp` must match. Only `iat` gets five seconds of clock tolerance; `exp` and `nbf` remain strict. Check the system clock for time failures. A browser acknowledgement is not proof of local authorization. If the client could not be saved or the account list is empty, stop and reconcile the remote connection separately. REM cannot reconstruct a missing client ID from the display name.

Use a trusted user session without debugging, preload flags or concurrent authorization operations. REM stores account metadata and encrypted tokens in the OS user's private `~/.rem-chatgpt/`, separate from experiments, with the encryption key in Secret Service. Never copy this directory into the repository, worker images or backups shared with others. Protect the desktop account: an untrusted process with the same unlocked keyring is outside this protection boundary. There is no plaintext fallback. REM's authorization client uses only HTTPS to `auth.openai.com` for token exchange, signing keys and revocation discovery/revocation. Workers remain offline. See OpenAI's [registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) and [session rules](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions.md).

## Phase 3 — one supervised subscription proof

**Not part of authorization, a worker, a trial or an unattended run.** Only after separate approval, from a private trusted Linux terminal with no concurrent authorization actions, verify account 1 is current and, in [ChatGPT Settings → Usage](https://chatgpt.com/settings/usage), that REM has plan access and the intended limit, **credit use is disabled** and **automatic reload is off**. A configured app limit alone is insufficient. Check isolation as described below. If any control is unclear, stop. The documented transport has no per-request credit switch or billing attestation; REM requires the operator to confirm these settings and authorize the single request interactively. A pass does not certify actual charges.

**Offline isolation check (no account, provider connection or reservation):**

```sh
npm test -- test/subscription-boundary.test.ts test/subscription-tls.test.ts --reporter=verbose
```

The **real rootless namespace** test is mandatory, including in CI. It requires `/usr/bin/bwrap`, permission to create user and network namespaces and support for disabling nested user namespaces. The active Node 22 executable is mounted read-only at `/node`, even when installed in a runner tool cache outside `/usr`. TLS tests use disposable in-memory fixtures and `/usr/bin/openssl`. If host policy prevents isolation, use a compatible ephemeral Linux VM (such as the tested Fedora host); do not disable protections or run the proof.

Before unlocking the keyring, REM starts the inference client in a fresh Bubblewrap network namespace with no external interface, no capabilities, a cleared environment, read-only runtime and selected modules, and no host home or keyring mounts. It compares Bubblewrap's kernel namespace ID with the client's `/proc` report and the controller's namespace. The client requires loopback only and `ENETUNREACH` for a documentation address. Setup failure stops before authorization lookup, reservation or provider DNS. There is no unconfined fallback.

The trusted host controller—not the isolated client—can resolve and dial a single IPv4 address for `api.openai.com:443` after reservation. It rejects local and special-use addresses and bridges one private socketpair, not a listening proxy. Only the isolated HTTPS client receives the access token over a separate inherited pipe, never argv, environment or an experiment worker. The client authenticates `api.openai.com` with TLS and fixes the request path. The namespace restricts network access; it does not inspect encrypted HTTP, sandbox the trusted controller or protect against a compromised host. Keep the checkout, runtime and user session trusted.

**Live command reference only — not a demonstration step.** An existing reservation, including `UNCERTAIN`, blocks this command. Do not retry it. For an unused slot, separate approval and the exact phrase shown in the terminal are required. `yes` stops before credential lookup, reservation or dispatch.

```sh
node src/subscription-proof.ts --supervised 1
```

The command reads account 1 through a read-only connection using the desktop keyring. It refuses incomplete, expired or near-expiry grants without renewal. The only provider request allowed is one [streamed Responses POST](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) to `https://api.openai.com/v1/responses` with that OAuth access token, `store: false` and `stream: true`. It uses the guide's fixed `gpt-6.2-sol` example, without a catalog request or model fallback. If unavailable for this account, stop. No API key, alternate route, tools, repository input or automatic retries. The synthetic task classifies an array-bound regression; only the expected classification with a matching `response.completed` and complete stream passes.

The deadline is 60 seconds from confirmation, including credential lookup. REM caps the response body at 65,536 bytes and streamed answer at 32 bytes, locally aborting on overflow. [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) prohibit `max_output_tokens`; local cancellation is **not** a server-side generation cap. No model output is printed or stored.

REM exclusively creates `~/.rem-chatgpt/phase3/` and commits the one-request reservation and zero-spend policy to `controller.sqlite` there **before dispatch**, separate from authorization, simulations and Dream Receipts. The terminal record and console output include whether dispatch was attempted, the HTTP status if known, a sanitized outcome and aggregate token counts if reported. `dispatchAttempted` is not proof of provider receipt or completion. `usage: null` means unknown, not free. Token counts are not a credit or billing receipt.

Any existing `phase3/` blocks another run, even after denial, allowance exhaustion, timeout, a lost connection or interruption before SQLite initialization. A crash can leave no terminal record. **Never retry, delete or reset the directory or ledger.** Preserve them, check ChatGPT Usage and reconcile independently. Neither a successful proof nor sign-in enables general inference or publication.

## Offline worker probes

Use `/usr/bin/podman` rootless with cgroups v2. Pre-pull the Node image once as the same user; the probes never pull it themselves. Do not substitute a host process if isolation is unavailable.

```sh
podman pull docker.io/library/node@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3
node src/probe.ts
```

Require `PASS` for both `experiment` and `coding`. The coding probe checks isolation, not model access.

**Optional Tirion integration probe:**

```sh
node src/tirion.ts /absolute/path/to/trusted/tirion
```

Replace the placeholder with the canonical path to the trusted Linux ELF executable, not a symlink or shell launcher. It must be owned by you or root and not writable by group or others. The command copies only that binary to a local image. It checks the storage JSON, the expected rejection of interactive-only `/status` over stdin, and timeout and cancellation while waiting for EOF. Expected failures are not coding successes. The provider is unreachable by design. No host workspace or credentials are mounted.

## Morning Report

With the controller stopped, generate the offline Morning Report from the checkout root:

```sh
npm run rem -- morning
```

Open `.rem/morning.html` directly in a browser or read `.rem/morning.md`. Both views use the same snapshot. Expand a Dream Receipt to compare assertions with CLI exit codes and recorded checkpoint times. **Print report** includes the evidence. **Read briefing** is optional and only appears when the browser offers an on-device English voice. The dashboard needs no server, CDN, provider or external script. Keep the files private and retain their relative paths for the local JSON links.

The command only writes the report pair. It does not start or resume work, run a target, read authorization state, or publish anything. It checks existing controller receipts and saved Podman recovery proofs against local Git inputs, attempt and observation records, and Omega checkpoints. Recovery proofs are shown separately; a repeated fix isn't a second discovery. Pending SQLite writes, incomplete records, missing JSON exports and verification failures are flagged for review. The displayed SHA-256 identifies the compact ledger JSON, not the pretty-printed export. A replay recorded with a different harness is excluded from totals even if its files match the ledger. Preserve it for review against its original harness. Don't delete a journal or retry uncertain work to populate the report. Times are recorded UTC intervals, not evidence of continuous unattended operation. Worker limits aren't measured resource consumption.

### Night Shift Stability Report

The final section of the HTML and Markdown reports is tied to one completed local study from revision `9713b19`. It checks the study plan and manifest against Omega checkpoints, observation digests, screenshots, browser identity, timings and measured results. A fresh checkout without that private study shows the section as unavailable. A new calibration or study does not replace it. Missing or inconsistent study evidence does not invalidate independent trial results. Generating the report reads saved measurements; it does not start a study or embed the original screenshots.

The window measures unattended monitoring, **not** continuous regression testing or AI inference. Setup, work past the final boundary and shutdown are separate. Expand the observation timeline for the UTC readings behind the charts. A missing CPU delta (for example, after the process set changes) is not zero. No study results contribute to historical trial totals or Dream Receipts.

### Development case: UTC midnight rollover

This supervised, Tirion-assisted functional test covers REM's own Morning Report. It is separate from the deterministic target experiments and the provider request. Its fixture duration, checks and outcome do not contribute to trial totals.

The agent timeline follows checkpoint order. When a trial crosses midnight UTC, each visible start time must include its date and milliseconds. Same-day trials keep the compact clock display.

In the synthetic 12-second case in [test/morning.test.ts](../test/morning.test.ts), the HTML timeline showed `23:59:59.125` followed by `00:00:01.125` under the report's end date. The order was correct, but the missing dates made time appear to run backwards. The test failed before the fix and passed with `2026-12-31 23:59:59.125` followed by `2027-01-01 00:00:01.125`. It checks all six visible labels and their ISO timestamps, the Markdown timestamps and runtime, and the same-day display.

Run just this case with `npm test -- test/morning.test.ts -t 'visible UTC timeline'`. It renders synthetic data in memory, not saved Dream Receipts.

## Historical replay: markdownlint-cli #689

External study target: [markdownlint-cli](https://github.com/igorshubovych/markdownlint-cli), MIT, copyright (c) 2016–2020 Igor Shubovych. Keep its license with any copies. The probe reads fixed commit `5606033542fff4f91cedad1542c33ce02bd12fbf` from a separate bare repository. Use `/usr/bin/git` for the replay, trial and report verification. In a fresh workspace only, after `doctor` and the Podman isolation checks, run these commands one at a time. Stop on error; the redirects are for initial setup, not overwriting existing archives.

```sh
env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 git -c core.hooksPath=/dev/null -c fetch.fsckObjects=true clone --bare --single-branch --no-tags https://github.com/igorshubovych/markdownlint-cli .rem/markdownlint.git
(umask 077 && set -C && node src/baseline.ts fetch > .rem/baseline.json)
node src/baseline.ts check
npm run rem -- replay
```

`fetch` downloads only pinned npm tarballs and checks integrity. `check` rechecks each archive, unpacks it in the offline container and checks the CLI version and linting of clean Markdown. The baseline alone is not a reproduction.

`replay` runs the deterministic Omega Archivist → Experimenter workflow. The Archivist verifies the fix's parent `bcd2150442b2e9724a6d4bfa646686867a916f6e`, the change scope, upstream test and identical input fixture and lock. The Experimenter runs the regression assertion twice per revision in separate offline containers. This replays the upstream CLI behavior, not the entire AVA suite. The expected failure is exit 1 **with both** a missing-configuration diagnostic and lint errors, followed by exit 4 with only the configuration diagnostic on the fix. A container failure does not count as a product failure.

Look for `HISTORICAL_REPRODUCED` and exit 0. A completed workflow persists its fingerprint, trials, checkpoint hashes and Dream Receipt in `.rem/controller.sqlite` and exports `.rem/dream-<fingerprint>.{md,json}`. Even `INCONCLUSIVE` is saved and exits nonzero. Running `replay` again retrieves the original receipt without repeating the experiments. For independent reproduction use a fresh trusted REM checkout and the setup above, not deletion of an existing ledger. A historical reproduction is not a new discovery or a REM-authored repair.

`src/oauth-proof.ts` is a **non-executable specification** for the existing ChatGPT OAuth profile only. Neither replay nor the tests launch it. Provider-side credit prevention, verified provider-only network and credential isolation, and explicit approval are still required.

## Supervised offline trial and recovery

After replay setup, verify the bare repository includes snapshot `4433973f39407f4e8b5dbead4108f982265c5d01`. Fetch its archive **only on initial setup**. Stop if the commit is missing or the fetch fails.

```sh
/usr/bin/git --git-dir=.rem/markdownlint.git cat-file -e '4433973f39407f4e8b5dbead4108f982265c5d01^{commit}'
(umask 077 && set -C && node src/baseline.ts fetch-snapshot > .rem/snapshot.json)
```

```sh
npm run rem -- trial
```

The Archivist → Dreamer → Experimenter → Healer → Guardian → Narrator workflow pairs malformed YAML with a file containing lint errors. Check `cached` and `decision`, not just the exit code. `PREVENTIVE_REGRESSION` means the historical parent failed while the fix, pinned snapshot and historical candidate passed. `REPRODUCIBLE_SNAPSHOT_FAILURE` also exits zero but requires investigation; it is not proof of a novel defect. The candidate is a disclosed adaptation of the historical fix, not model output. A preventive result does not establish a new defect or verify a target quality gate. Review the private `dream-<fingerprint>.{json,md,test.mjs}` artifacts; never execute the generated test on the host.

After an interruption, first confirm the old controller and workers have stopped. **Do not retry a running or uncertain reservation**; it requires independent reconciliation. If the ledger is clear and the original 180-second trial deadline has not expired, the same supervised `trial` command restores the last committed Omega checkpoint. It rechecks the pinned inputs and saved evidence, skips completed experiments, and keeps the original shift and checkpoint IDs across run IDs. A finished receipt is returned from cache, not executed again. Incompatible, damaged or expired partial trials are not reset automatically. Do not delete the ledger or change deadlines to force recovery. The standalone `src/recovery.ts` proof does not repair a trial.

`test/trial.test.ts` exercises process loss with real Omega and disposable SQLite state, substituting fixtures for Git inputs and Podman execution. It neither launches a target nor contacts a provider.

## Supervised Podman recovery proof (opt-in, separate from `rem trial`)

Complete the ordinary trial first. The supervisor requires the production trial table and existing Dream Receipt files; `doctor` alone is insufficient. Check all prerequisites below before running **once** from the reviewed checkout root with separate explicit approval:

```sh
node src/podman-proof.ts --supervised
```

- Use Linux, non-root Node 22.18–22.x without Node flags, the installed locked dependencies, `/usr/bin/git`, `/usr/bin/python3` with SQLite (immutable production preflight), and `/usr/bin/podman` rootless with cgroups v2. No downloads, logins or credentials are needed. The exact image above must already be local. Do not substitute a host worker.
- Use an idle, dedicated Podman store with no containers, no other activity, and readable `file` or `journald` events. The proof requires full container IDs, image identity and nanosecond start timestamps. Leave the production controller stopped and its owner-only `.rem/` quiescent, with no SQLite sidecars, pending trials or unresolved reservations. Keep the clock stable.
- The approved bare repository must contain the pinned objects, with independent pack or loose files, no alternates or links. Both verified offline archives must already exist. Allow space for another private copy. The proof copies only Git object data and the shallow boundary, not repository configuration, hooks, credentials, the production ledger or receipts. It pins the copy's HEAD to the reviewed snapshot.

The supervisor creates `.rem/podman-proof-XXXXXX/` with its own `.rem/`. It interrupts only its first child, synchronously after committing `candidate-malformed-2` (11 passed reservations, 11 observations, 4 checkpoints). It checks the committed WAL state and actual Podman starts before launching the ordinary trial CLI in the same disposable directory. Omega resumes under the **original** 180-second deadline; there is no manual pause or deadline reset. The second process must add exactly four workers and finish with the same shift, unchanged original rows, seven checkpoints across two runs, no outstanding reservations and a verified `PREVENTIVE_REGRESSION` receipt. No inference, publication or target quality analysis is performed.

Accept only exit 0 with `productionUnchanged: true`. The supervisor compares SHA-256 digests for the production controller and existing receipts before and after the proof. Keep `interrupted.json`, `verified.json`, the disposable ledger and its receipt private. Never execute the exported `.test.mjs` on the host. On any preflight, interruption, accounting, isolation, deadline, integrity or preservation failure, **stop**. Do not relaunch, resume manually, remove evidence or clear reservations. Confirm controller and worker termination and reconcile independently. The proof is not part of `npm test` or `npm run coverage`.

## SonarQube Cloud setup

1. After publication is approved, import `push-car1/rem` through the GitHub integration in SonarQube Cloud. Limit repository access to REM. Choose GitHub Actions analysis, disable automatic analysis for this project and leave the event gate unchanged.
2. Copy the organization and project **keys**, not display names, into GitHub → Settings → Secrets and variables → Actions → Variables as `SONAR_ORGANIZATION` and `SONAR_PROJECT_KEY`.
3. Only after credential approval, store a least-privilege analysis token as the Actions **secret** `SONAR_TOKEN`. Never paste it in chat or in a file. This workflow assumes the default Cloud region.
4. Run **Actions → REM quality proof → Run workflow** on `main`. Compare the Cloud analysis revision to the full GitHub SHA, confirm LCOV import and inspect the actual gate. This is not a PR workflow. See [SonarSource's GitHub Actions guide](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/ci-based-analysis/github-actions-for-sonarcloud).

## Quality evidence

The manual GitHub Actions workflow is for approved REM main-branch analysis only. It requires `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` and an approved `SONAR_TOKEN` secret. No project or credentials are provisioned by this checkout. A local test, a workflow file or a REM gate does not certify a target patch. Only a trusted result for the expected project, commit and analysis ID can pass the local evidence check.
