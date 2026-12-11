<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/mark-dark.svg">
    <img src="docs/assets/mark-light.svg" alt="" width="81" height="72" align="absmiddle">
  </picture>
  &nbsp;Perfectman
</h1>

<p align="center"><strong>A chat engine decides when AI characters may speak; a language model writes what they say. Whether the engine's decision, rather than the prompt, keeps a character silent is tested in registered experiments, with mixed results across two small local models.</strong></p>

<div align="center">

[![PR Gate](https://img.shields.io/github/actions/workflow/status/caiotheodoro/perfectman/pr-gate.yml?branch=main&style=flat-square&label=PR%20gate&labelColor=0D1117&color=7C6BF0)](https://github.com/caiotheodoro/perfectman/actions/workflows/pr-gate.yml)
[![Node](https://img.shields.io/badge/Node-22-7C6BF0?style=flat-square&labelColor=0D1117)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-7C6BF0?style=flat-square&labelColor=0D1117)](LICENSE)
[![Stars](https://img.shields.io/github/stars/caiotheodoro/perfectman?style=flat-square&labelColor=0D1117&color=E8A33D)](https://github.com/caiotheodoro/perfectman/stargazers)

[**Quickstart**](#quickstart) · [What this is](#what-this-is) · [Run it free](#running-with-a-real-model-for-free) · [Behavior tests](#behavior-tests) · [Architecture](#architecture) · [Open questions](#status--open-questions)

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
    <img src="docs/assets/hero-light.svg" alt="Four personas joined by ties whose thickness shows attention, one amber tie labelled private alliance, and a fifth persona drawn as a dashed outline apart from the group, joined only by a dotted line and labelled inferred exclusion." width="880">
  </picture>
</p>

## What was asked and what was found

**Question (registered).** In a scene where a character should hold back, does the engine's decision keep the message from being sent, or does the writer model hold it back anyway? The rule and the reading rule are frozen in [`experiments/decision-gate/sampled/PRE-REGISTRATION.md`](experiments/decision-gate/sampled/PRE-REGISTRATION.md).

**Result.** Mixed. With Qwen2.5-1.5B, removing the engine decision adds 1.27 holder messages per scene [0.80, 1.67], and a seeded coin adds 0.73 [0.33, 1.07]. With Llama-3.2-1B, removing the decision adds 0.87 [0.53, 1.20], but the coin contrast is not separated (0.53 [0.13, 1.00], Holm p 0.234375). The engine passed both hold signals in 6 of 15 runs for each model, so the scene-validity caveat is part of the result. These values come from `families.primary` and `arms.engine` in [`analysis-qwen15.json`](experiments/decision-gate/sampled/results/analysis-qwen15.json) and [`analysis-llama1b.json`](experiments/decision-gate/sampled/results/analysis-llama1b.json), rendered in [`experiments/decision-gate/sampled/RESULTS.md`](experiments/decision-gate/sampled/RESULTS.md).

**Floor.** Always-act (every character consulted every pulse) and a seeded coin are the registered floors. Always-act is the prompt-only alternative a developer might ship; the coin is the random-decision floor. Experiment 4 had no consult-rate-matched random-decision arm, so the primary contrasts do not hold opportunity equal. Neither consult-equal blind control is positive and separated in either model.

**What failed with a language model.** Under the scripted stand-in this model produces delayed messages, private channels, and inferred exclusion. The system does not use a script for each social interaction. The behavior tests run on that stand-in, so they show what the engine does with it and not what a language model does. With the one small language model that was run, on 4 of the 24 pulses of a scene, the private-channel signal failed in both scenes that carry it and the inferred-exclusion signal failed in the one scene that carries it, in every arm and in both runs. The stand-in fails one of those three at the same 4 pulses. See [`experiments/decision-gate/RESULTS.md`](experiments/decision-gate/RESULTS.md), "Limits".

**Who uses this answer.** A developer of multi-agent chat or NPC dialogue who must decide whether to keep an engine-side turn gate or to let the writer model decide from a prompt instruction. On experiment 4's scenes, dropping the gate when it is needed costs, per three-pulse scene, 1.27 unwanted messages from the character who should hold back with Qwen2.5-1.5B and 0.87 with Llama-3.2-1B, plus 2.33 extra holder model calls and the tokens and CPU-seconds in [`experiments/decision-gate/stakes/results/stakes.json`](experiments/decision-gate/stakes/results/stakes.json) (the USD figure is the counterfactual hosted-endpoint price of the same token volume, about $0.47 per 1,000 scenes for Llama at a price quoted on 2026-12-09, not the zero-dollar monetary cost of the registered local runs; Qwen is not priced). Keeping the gate when it is not needed costs the speaking character 1.20 wanted messages per scene with Qwen. On experiment 4's 15 scenes, the cost of keeping the gate when it is not needed for Llama-3.2-1B is not distinguishable from zero (models.llama1b.gateWhenNotNeeded.wantedSpeakerMessagesLostPerScene in `experiments/decision-gate/stakes/results/stakes.json`); the price above is an upper reading, not a measured loss. These are post hoc prices of registered contrasts on 15 scenes, not general rates.

Perfectman is a social-simulation engine: fictional characters share chat channels and decide for themselves when to speak. Agents do not take fixed turns. Each one runs an internal model of attention and emotion to pick an action, and silence is a valid pick. The engine decides when an agent gets a turn; the language model then picks what the turn is (a message, a reaction, a private channel, or silence) and writes the words.

The model uses event visibility, attention, interpretation, motivation, emotion, pressure, and inhibition. Pressure pushes an agent toward acting and inhibition holds it back; the engine weighs the two before it gives the agent a turn. The rule has exceptions in code: being addressed directly can lift a delay-favoring inhibition, but never a no-op-favoring one. An early 8-scene live experiment did not establish the decision claim at its own threshold. The later 15-scene sampled experiment holds the holder's provider-consult count equal in two blind-control contrasts; its two small local models disagree, so the result is mixed bounded evidence with scene-validity and execution caveats: see [`experiments/decision-gate/RESULTS.md`](experiments/decision-gate/RESULTS.md) and [`experiments/decision-gate/sampled/RESULTS.md`](experiments/decision-gate/sampled/RESULTS.md).

### Highlights

- **Action selection:** [measured: mock only] A ten-stage pipeline selects an action. The agent can remain silent.
- **Inferred exclusion:** [not verified with a language model] Under the scripted stand-in, an agent can infer exclusion from the absence of public messages, without an explicit notification.
- **Private channels:** [not verified with a language model] Under the scripted stand-in, agents can create private channels through curiosity, gossip, jealousy, secrecy, or relationship repair.
- **Biased memory:** [measured: mock only] Emotion can change the episodic memory and relationship memory. These memories are not exact event records.
- **Behavior tests:** [measured: mock only] 42 scenes, 132 deterministic runs [without a model connection](#behavior-tests). 325 of 336 signals pass; the other 11 are the 11 known failures listed with their reasons in [`scripts/ci/bench-known-failures.json`](scripts/ci/bench-known-failures.json). CI fails on any failure outside that list. The signals have 2 known blind spots of one kind and 1 of another, listed in [`scripts/ci/bench-known-blind-spots.json`](scripts/ci/bench-known-blind-spots.json): 2 scenes fail the same signals whether or not the engine runs, and switching off 1 engine stage (inhibitions) does not make any scene fail more in every variant.

> [!NOTE]
> **Status:** This is an early experiment before version 1.0. The event-oriented
> runtime and social presence engine operate together. Work continues on
> exclusion, masking, grudges, and biased memory. Errors and limitations remain.

## Table of contents

- [What was asked and what was found](#what-was-asked-and-what-was-found)
- [Reproduce the headline](#reproduce-the-headline)
- [What this is](#what-this-is)
- [Related work](#related-work)
- [Quickstart](#quickstart)
- [Watch a run in the browser](#watch-a-run-in-the-browser)
- [Turn a saved run into video](#turn-a-saved-run-into-video)
- [Running with a real model, for free](#running-with-a-real-model-for-free)
- [Write your own characters](#write-your-own-characters)
- [Behavior tests](#behavior-tests)
- [Architecture](#architecture)
- [Status / open questions](#status--open-questions)
- [Releases](#releases)
- [Contributing](#contributing)
- [License](#license)


## Reproduce the headline

Needs Node 22 exactly (see `.nvmrc`; Node 24 and later fail to build `better-sqlite3` at this lockfile).

```bash
pnpm install --frozen-lockfile && pnpm -r build && pnpm repro:headline
```

This is the default from-rows mode (`--from-rows` names it explicitly). It verifies every committed experiment-result checksum manifest, including the sampled pilot and stakes artifacts, copies and checksums each registered row/plan input into scratch before analysis, verifies those inputs again afterward, regenerates each registered sampled-experiment analysis from the scratch copies, requires the regenerated output to be a controlled regular file byte-equal to the committed analysis file, reruns the checksum and report checks, and prints each model's verdicts only when those checks pass. Checksum manifests have standard pin-list semantics: every pinned path is required and verified, while an unpinned neighboring file is outside that manifest's coverage rather than automatically evidence or an error. The registered model artifacts are machine-readable in `scripts/repro/models.json`; `node scripts/repro/fetch-models.mjs` is the registered fetch path; when intentionally run it uses revision-pinned URLs, fills a local cache with symlink-refusing exclusive temporary writes, and refuses a byte-count or sha256 mismatch, but that fetch is not part of the no-model command. `pnpm repro:headline --live --experiment replication` is the reserved live path for experiment 5 after its freeze and committed rows; it is not available before then and fails closed. Rows differ between live runs because the local inference servers are stochastic; verdicts and intervals are what a live rerun compares. Experiment 4 has no live rerun at this revision: its personas fail the `research_local` provenance gate.

## What this is

Each agent action goes through this pipeline:

```text
event → visibility → attention → interpretation → motivation
      → emotion → pressure → inhibition → intent → resolver → committed event
```

Any stage can stop an action. Silence is a valid result.

The pipeline supports these behaviors:

| Behavior | What it looks like |
|---|---|
| **Selective attention** | An agent can select a message for attention and then send a message or remain silent. |
| **Private alliance** | An agent can create or enter a private channel through curiosity, gossip, jealousy, secrecy, or relationship repair. |
| **Inferred exclusion** | An agent can infer exclusion from the absence of public messages. |
| **Meaningful lateness** | A delay can change the meaning of a message. |
| **Biased memory** | Emotion can change the memory of an event. |

A rule-based spectator layer uses the committed event log to give a narrative
summary of social changes. This summary does not contain backend metrics.

## Related work

A primary-source comparison with Generative Agents, CAMEL, SOTOPIA, AgentSims,
and Concordia is in [`docs/research/related-work/README.md`](docs/research/related-work/README.md).
It compares turn allocation, silence, private channels, memory, and evaluation,
and it is explicit about what the comparison does not establish.

## Quickstart

The application requires Node.js and [pnpm](https://pnpm.io/).

Install the dependencies. Then build the application:

```bash
pnpm install
pnpm build
```

Create the local configuration directories. Then copy the example configuration:

Git ignores these local configuration paths to protect persona data.

```bash
mkdir -p config/personas config/persona-notes
cp examples/simulations/mock.inline-personas.example.json config/index.json
```

Start the simulation:

```bash
pnpm --filter @perfectman/server simulation
```

The default configuration uses `providerType: "mock"`. This simulation does not
require an API key or a model.

## Watch a run in the browser

The CLI writes a static HTML file after the run stops. The web runner takes
markdown instead of JSON and streams the run while it happens:

```bash
pnpm build
pnpm web
```

Open `http://localhost:4317`. The landing page plays a scripted film (no account or
API key) drawn by the same engine as a live run; flip the switch under it to read
what the characters think instead of what they say.

Type one line, pick a starter, or choose **Start a room** to reach the setup page.
A story is already selected: pick another, or **Write your own** (two to six
characters, each with a personality and a private goal). The form writes ordinary
Markdown; no Markdown knowledge is needed. At this revision a self-written
generated room is compile/mock inspection only: authorship and consent are
unverified, so its personas carry unknown provenance and run-start preflight
blocks real local inference and non-local provider egress before any probe. Do
not paste a hosted-model API key expecting that generated room to run.

<details>
<summary>Editing the files, the compiled config, and UI work</summary>

You can also edit the [built-in casts and scenes](examples/presets/) as Markdown
or upload your own, under **Edit the files yourself**. Use the Perfectman logo to
reopen the landing page.

The form compiles the markdown on every change and shows the resulting config
before anything runs — cast, channels, detected language, and which canonical
persona each agent inherited its engine calibration from. Agent thinking and
per-pulse emotion are operator events with no table behind them, so each run
also writes `out/runs/<id>/replay.json`, which is the only place they survive.

For UI work, `pnpm web:dev` serves the interface with hot reload on port 5317
and proxies the API to the run server.

</details>

## Turn a saved run into video

Use an existing transcript, replay, or script to create a local MP4 and an
interactive story viewer with channels, private conversations, and music:

```sh
pnpm video --input examples/video/peacemaker.json --out out/peacemaker.mp4
```

The command keeps source order and recorded emotion data. It requires FFmpeg
and a completed build. See [video inputs and usage](docs/video/README.md).

## Running with a real model, for free

These options can supply a model endpoint without a paid API key. A model
endpoint is not sufficient to run personas: run-start preflight checks every
non-mock agent against the persona-provenance gate before endpoint health
probes, and real local inference requires at least research-local permission.
The committed `qwen3-local`, `qwen3-8b`, and `freellmapi` JSON examples do not
carry provenance ledgers, so copying them is expected to fail preflight closed.
They are configuration-shape examples, not runnable real-model quickstarts. A
fictional persona needs an active v1 provenance ledger that passes
`research_local`, including its per-source consent rule; non-local provider
egress is stricter. The loopback test is only a boundary heuristic, not custody
proof, and passing this structural gate is not consent evidence or a
deployment-safety claim. See
[`docs/persona-provenance.md`](docs/persona-provenance.md).

One bounded non-measurement exception is registered in
[`examples/simulations/live-quickstart/`](examples/simulations/live-quickstart/README.md):
two clean-room synthetic personas, one two-agent smoke configuration, exact
input-file hashes, a commit-capture rule, and the exact Qwen2.5 GGUF artifact
identity. It exists to smoke the replication path with a hash-checked loopback
server. It is not a behavioral benchmark, a rerun of any registered experiment,
a publication/deployment clearance, or a safety claim. Provenance-blocked
no-op rows are setup failures and are excluded from measurement-shaped
aggregation rather than counted as model silence.

<details>
<summary><strong>Native Ollama</strong> — recommended on macOS / Apple Silicon</summary>

Docker Desktop does not support GPU passthrough on macOS. The reported speed is
approximately 1.2–1.5 tokens per second with Docker on the CPU. The reported
speed with native Metal is approximately 40 tokens per second.

Install Ollama directly on macOS. Then download the model. Start the server:

```bash
brew install ollama        # or download from https://ollama.com
ollama pull qwen3:1.7b
ollama serve               # API on :11434
```

`examples/simulations/qwen3-local.example.json` shows the configuration shape.
As committed it has no provenance ledgers, so copying it must fail the
preflight described above rather than produce a model run.
</details>

<details>
<summary><strong>Local Qwen3 via Docker</strong> — Linux with an NVIDIA GPU</summary>

```bash
pnpm qwen:dev              # pulls qwen3:1.7b, portable CPU-safe default
# or: pnpm qwen:dev:8b for the 8B model
```

If your machine has an NVIDIA driver, enable GPU passthrough with this command:

```bash
docker compose -f docker/qwen3/qwen3.compose.yml \
               -f docker/qwen3/qwen3.gpu.compose.yml up -d
```

When the simulation also runs in a container and uses `http://qwen3:11434/v1`,
the gate treats that non-loopback container address as provider egress. A
research-local-only ledger does not satisfy the provider-egress gate.
</details>

<details>
<summary><strong>FreeLLMAPI</strong> — one proxy for free-tier provider keys</summary>

```bash
cp .env.example .env   # set FREELLMAPI_ENCRYPTION_KEY
pnpm freellm:dev       # API on :3001, dashboard on :5173
```

Add the provider keys in the dashboard. Create a unified key in the dashboard.
Set `FREELLMAPI_KEY` in `.env`.

This is a proxy to external providers: persona prompts leave the machine even
though the visible proxy address is loopback. The endpoint classifier cannot
prove what that loopback service does with a prompt, so treat this path as
provider egress. Do not use it with personas whose provenance does not satisfy
the provider-egress gate; the committed example has no provenance ledger and is
preflight-blocked.
</details>

<details>
<summary><strong>Simulation in Docker</strong> — local Node.js and pnpm are not necessary</summary>

```bash
mkdir -p config
cp examples/simulations/mock.inline-personas.example.json config/index.json
docker compose -f docker/app/app.compose.yml up --build
```

The first Compose file determines the base directory for relative paths. Keep
`docker/app/app.compose.yml` first so that these paths use `docker/app/`.

If Ollama runs in the same Compose project, set the provider `baseURL` to
`http://qwen3:11434/v1`. This address uses container DNS. A localhost address
refers to the simulation container itself.

Start the services. Then display the simulation log:

```bash
docker compose -f docker/app/app.compose.yml \
               -f docker/qwen3/qwen3.compose.yml up -d
docker compose -f docker/app/app.compose.yml \
               -f docker/qwen3/qwen3.compose.yml logs -f simulation
```

For a real provider, give the container read-only access to the `.env` file that
the CLI uses:

```bash
docker compose -f docker/app/app.compose.yml run --rm \
  -v "$PWD/.env:/app/.env:ro" simulation
```
</details>

## Write your own characters

Casts and scenes are Markdown under [`examples/presets/`](examples/presets/).
Copy a cast, give each character a personality, a voice and a private goal, and
pick it in the web runner. Characters are fictional; do not model real people.
The exact file contract and embedding boundary are in
[`docs/scenario-authoring.md`](docs/scenario-authoring.md).

## Behavior tests

The behavior tests check what the social engine does, not how good the text
is. Every run uses a mock provider, so no model or API key is needed.

```bash
pnpm bench             # the whole registry and the drama scenarios, then the gate
pnpm bench:floor       # the same runs with zero pulses, then the floor check
pnpm bench:mechanism   # the same runs with the inhibition stage off, then the mechanism check
pnpm bench:decision    # eight hold scenes with a provider that is told no inhibition, then the decision gate
```

Each scenario declares expected signals (an event was committed by the run, a
private channel was opened, an emotion rose from its seed or held a floor) and
runtime probes. CI runs the same steps. Probe results are recorded for
comparison but not gated.

Under [`docs/adr/0029-mock-dice-agent-hash.md`](docs/adr/0029-mock-dice-agent-hash.md),
the bench mock's dice key on a hash of the whole agent id rather than its length.
The predeclared re-key changed 0 of 336 declared-seed signal results and left
325 passes inside the old 322 to 326 twenty-offset range; both spreads are in
[`docs/bench/seed-spread-length-keyed.json`](docs/bench/seed-spread-length-keyed.json)
and [`docs/bench/seed-spread.json`](docs/bench/seed-spread.json).

- **The gate** (`scripts/ci/check-bench-gate.mjs`) first requires exact coverage
  of the frozen registry mirrored in
  [`scripts/ci/behavior-registry.json`](scripts/ci/behavior-registry.json): all
  42 active scenes and all 132 deterministic runs, in canonical order and mock
  mode, with no missing, extra, renamed, duplicated, reordered or stale entries.
  It then fails on any failed signal that is not in the known-failures list, and
  on any entry in that list that has started passing. The list lowers no
  threshold, and the printed pass rate counts its entries as failed. The eight
  decision-hold scenes are the registry's one explicit exclusion; they are not
  behavior-bench scenes and are covered exactly by the decision gate below.
- **The floor** (`scripts/ci/check-bench-floor.mjs`) runs every scenario with
  the engine never stepped. Both reports must exactly cover the frozen registry.
  It fails if any scene still passes all of its signals, or fails exactly the
  same signals as it does with the engine, because that scene's signals are not
  testing the engine.
- **The mechanism-off arm** (`scripts/ci/check-bench-mechanism.mjs`) runs every
  scenario with the engine's inhibition stage switched off, requires the same
  exact registry coverage in both reports, and compares each run's failed
  signals with the full run's.
- **The decision gate** (`scripts/ci/check-decision-gate.mjs`) runs the frozen
  grid of eight two-agent scenes and three replicates in which the expected
  signal is an agent that stays silent
  (`packages/shared/src/scenarios/decision-holds.ts`; they are not among the 42
  scenes). Rows must match that grid exactly in arm, scene, replicate order and
  mock mode. The provider is handed no inhibition, so only the engine's decision
  can hold the turn. The engine must pass every run, and each of nine broken
  decision stages must be killed under a strict rule: it must fail at least
  one replicate in a strict majority of the eight scenes and fail more runs
  than it passes, so a mutant that passes nearly every run no longer counts
  as caught. The coin mutant is the thin margin (it passes 10 of 24 runs and
  is not killed at fewer than three replicates); the other eight fail every
  run. The registry gate above accepts three of those nine without a changed
  run. The scenes were chosen because the engine
  holds in them, so this pins the decision stage and says nothing about
  whether holding is good behavior. The same scenes were also run once with
  one small language model, with the decision replaced by "always act" and by
  a coin. Neither registered comparison passed the test's own threshold, so
  that run does not show that the signal reads the engine's decision when a
  language model writes the turn:
  [`experiments/decision-gate/hold/RESULTS.md`](experiments/decision-gate/hold/RESULTS.md).
  Experiment 4 retested that narrow question on 15 sampled scenes with two
  local models and two controls whose holder-consult differences were exactly
  zero. The primary always-act and coin-act contrasts do not hold
  holder-consult exposure constant: they compare different numbers of model
  opportunities, and no consult-rate-matched random-decision arm exists. The
  models disagree under the registered rule: Qwen2.5-1.5B has both primary
  contrasts positive and separated on the sampled scenes, while Llama-3.2-1B
  does not. Neither consult-equal control is positive and separated, and both
  models carry the same scene-validity caveat (the engine passed both hold
  signals in 6 of 15 runs). Read the pair as mixed bounded evidence about the
  instrument under unequal exposure, not model-general support or proof that
  decision content rather than consult opportunity caused restraint:
  [`experiments/decision-gate/sampled/RESULTS.md`](experiments/decision-gate/sampled/RESULTS.md).
- **Known blind spots** are listed with their reasons in
  [`scripts/ci/bench-known-blind-spots.json`](scripts/ci/bench-known-blind-spots.json):
  the scenes the floor cannot tell from zero pulses, and the engine stages
  whose removal does not make any scene fail more in every variant. Both checks fail on anything outside
  that list. The floor fails on a listed scene the arms now tell apart, and the
  mechanism check fails on a listed stage once some scene fails more signals
  with it off in every one of its variants.

The mock provider is a test double with its own dice, so these numbers describe
the engine under that mock and not under a language model. The measured floor,
the known failures, the blind spots and how each was found are in
[`docs/bench/behavior-floor.md`](docs/bench/behavior-floor.md).

Check the types. Then run the unit tests and hygiene checks:

```bash
pnpm lint       # typecheck, all packages
pnpm test:all   # unit tests + hygiene gates
```

The static engineering-hygiene slice is intentionally partial preparation; its exact
inclusions, exclusions, and caveats are in
[`docs/engineering-static-hygiene.md`](docs/engineering-static-hygiene.md).

## Architecture

The full design is in [`docs/README.md`](docs/README.md). It contains the
authoritative architecture, the emotion model, the social presence engine, and
open design questions.

The main layers have these responsibilities:

| Layer | Responsibility |
|---|---|
| **Event-oriented runtime** (`packages/server`) | It contains the append-only event log, command handlers, and intent resolver. It creates delivery, spectator, operator, and engine snapshot projections. It supports Socket.IO, Discord, stdout, and mock transports. |
| **Social presence engine** (`packages/engine`) | It calculates attention, motivation, emotion, pressure, and inhibition without I/O. |
| **Agent mind** (`packages/server/src/agent`) | It contains persona identity, writing style, and relationship beliefs. Its LLM runtime converts perception into intent. |
| **Behavior tests** (`packages/eval`) | It runs the scenario registry on the mock provider and checks signals and probes. It also holds the video renderer and the narrator. |
| **Continuity system** | It contains episodic memory, relationship memory, emotional drift, and rumination. Emotion can change the memory. |

## Status / open questions

This is an active experiment. It is not a completed product.

The [open design questions](docs/README.md#current-open-questions) include:

- What can spectators see from private channels?
- How much scoring logic does the system need?
- Which symbolic actions must the system keep?

Contributors can start with these questions.

## Releases

For each tagged release (`v*`), `docker-release.yml` publishes a runtime container
image to GHCR at `ghcr.io/caiotheodoro/perfectman`. The image tag omits the initial
`v`. For example, release `v0.1.0` produces image tag `0.1.0`. Releases that are
not prereleases also update `latest`.

Download the latest release image:

```bash
docker pull ghcr.io/caiotheodoro/perfectman:latest
```

For reproducible runs, use the pushed immutable image digest and exact source
commit rather than the mutable `latest` convenience alias. The forward-looking
release-evidence rule is in [`docs/release-policy.md`](docs/release-policy.md).

The run-server image fails closed off loopback. Supply `PERFECTMAN_ACCESS_KEY`
as a runtime secret before expecting non-loopback API access; deployment and
key-handling instructions are in [`docs/deploying.md`](docs/deploying.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Issues with the `good first issue` label
have a limited scope. You do not need to read the full architecture document to
start these issues.

## Star history

<a href="https://star-history.com/#caiotheodoro/perfectman&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=caiotheodoro/perfectman&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=caiotheodoro/perfectman&type=Date" />
    <img alt="Star history chart for caiotheodoro/perfectman" src="https://api.star-history.com/svg?repos=caiotheodoro/perfectman&type=Date" width="600" />
  </picture>
</a>

## License

[MIT](LICENSE)
