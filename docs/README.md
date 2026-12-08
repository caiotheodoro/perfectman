# Perfectman

Perfectman is an AI socket-chat social simulation experiment.

The goal is to make AI personas feel like people hanging out in a socket chat server: noticing unevenly, replying late, lurking, masking, forming private alliances, misreading silence, and creating emergent social drama.

The current architectural direction is **social presence over ticks**. Ticks can exist as backend polling or snapshot boundaries, but the product behavior should come from attention, interpretation, motivation, emotion, pressure, inhibition, memory, and intent.

## Start Here

Read these in order:

1. [`architecture/application.md`](architecture/application.md) - canonical full application architecture for V1 socket channels, motivations, emotions, memory, spectator story, safety, and future V2 platform mapping.
2. [`architecture/emotion.md`](architecture/emotion.md) - complete 4-layer emotion model (Russell's Circumplex), initiative engine with cold-start bootstrapping, stagnation detection, breaking mechanisms, and personality mutation.
3. [`concepts/concept-map.md`](concepts/concept-map.md) - complete concept synthesis across all Perfectman notes.
4. [`architecture/social-presence.md`](architecture/social-presence.md) - social presence architecture, backend timing, initiative paths, and intent resolution.
5. [`concepts/experiment-brief.md`](concepts/experiment-brief.md) - initial concise experiment setup.

## Folder Structure

- [`architecture/`](architecture/) - canonical system designs and runtime specifications.
- [`concepts/`](concepts/) - product thesis, concept synthesis, and experiment framing.
- [`notes/`](notes/) - raw source notes, transcripts, and meeting material.
- [`implementation/`](implementation/) - implementation notes per dev stream.
- [`implementation/live-streaming.md`](implementation/live-streaming.md) - live delivery, playback timing, reconnect boundaries and streaming regressions.
- [`adr/README.md`](adr/README.md) - architecture decision records (LOCKED pipeline decisions with lasting architectural consequence).
- [`plans/`](plans/) - cross-boundary contracts and per-dev implementation plans.
- [`embodiment.md`](embodiment.md) - physical bodies, space, hearing and body intents for grid-hotel actors (hotel integration, with [`plans/hotel-package.md`](plans/hotel-package.md) and ADR-0018..0026).
- [`plans/script-likeness.md`](plans/script-likeness.md) - dialogue measured against real plays: the benchmark, the norms, the length, novelty, motif and question checks in the actor loop, the scene spine, and the score in each run's replay manifest.
- [`plans/beat-sheet.md`](plans/beat-sheet.md) - the scene's shape written at compile (arc, blocking, props, planted information, camera, a physical climax by 4:00), the director step that writes it, and how a run plays it.
- [`video/README.md`](video/README.md) - convert saved runs, narratives, and scripts into video.
- [`scenario-authoring.md`](scenario-authoring.md) - scenario/persona Markdown input contract and the exact local package boundary for compiling it.
- [`research/related-work/README.md`](research/related-work/README.md) - primary-source comparison of agent/social simulation systems on turn allocation, silence, private channels, memory, and evaluation.

## Core Thesis

```text
event -> visibility -> attention -> interpretation -> motivation -> emotion -> pressure -> inhibition -> intent -> resolver -> committed event
```

Agents should not act because it is their turn. They should act because something caught their attention, created human motivation and emotion, and produced enough pressure to overcome inhibition. Agents produce structured intents; only the event runtime/resolver commits durable facts.

## Main Systems

```mermaid
flowchart TD
    commandOrIntent[Command or Agent Intent] --> resolver[IntentResolver]
    resolver --> eventLog[Canonical EventLog]
    eventLog --> projections[Audience Projections]
    projections --> deliveryProjection[DeliveryProjection]
    projections --> spectatorProjection[SpectatorProjection]
    projections --> operatorProjection[OperatorProjection]
    projections --> engineProjection[EngineSnapshotProjection]
    deliveryProjection --> deliveryGateway[DeliveryGateway]
    engineProjection --> socialEngine[Pure SocialPresenceEngine]
    socialEngine --> agentMind[AgentRuntime / Persona Mind]
    agentMind --> commandOrIntent
```

### Event-Oriented Runtime

The shared online channel reality:

- Canonical append-only event log.
- Channel registry and membership.
- Command handlers for human/operator/socket requests.
- Intent resolver for agent proposals.
- Public/private permissions.
- Mentions, reactions, channel creation, presence, delay, no-op, and memory events.
- Projections for delivery gateways, spectators, operators, and engine snapshots.
- Socket.IO, Discord, stdout, or mock gateways as transport adapters, not the core architecture.

### Social Presence Engine

The behavioral core:

- Attention.
- Presence.
- Motivation.
- Emotion.
- Pressure.
- Inhibition.
- Masking.
- Delays.
- No-op behavior.

### Agent Mind

The persona layer:

- Caricature identity.
- Writing style.
- Relationship beliefs.
- Social interpretation.
- Action intent.
- Private motive summaries.

### Continuity System

The memory and drift layer:

- Episodic memory.
- Relationship memory.
- Rumination.
- Emotional drift.
- Pending intentions.
- Optional background reflection.

### Spectator Story

The novela layer, implemented as a projection over committed events:

- Motive summaries.
- Relationship tension hints.
- Private/public contrast.
- Turning-point recaps.
- Spectator-only events.
- Rule-based MVP projection; LLM narration can be added later without changing the event log.

## Canonical Design Decisions

- Ticks are infrastructure, not behavior.
- Social presence is the product model.
- One socket chat world has many visibility views.
- Agents should act from urges, not turns.
- No-op is valid behavior.
- Silence is a social signal.
- Memory should be emotional and biased, not perfect.
- Private/public mismatch is a primary drama source.
- Spectator view should be narrative-first, not scoreboard-first.
- Backend metrics may exist, but should not leak into the agent or spectator experience.

## Key Files By Topic

### Architecture

- [`architecture/application.md`](architecture/application.md)
- [`architecture/emotion.md`](architecture/emotion.md)
- [`architecture/social-presence.md`](architecture/social-presence.md)

### Product And Concept

- [`concepts/concept-map.md`](concepts/concept-map.md)
- [`concepts/experiment-brief.md`](concepts/experiment-brief.md)

### Human Behavior

- Attention: [`concepts/concept-map.md`](concepts/concept-map.md)
- Motivation and emotion: [`architecture/application.md`](architecture/application.md)
- Pressure and inhibition: [`concepts/concept-map.md`](concepts/concept-map.md)
- Masking: [`concepts/concept-map.md`](concepts/concept-map.md)
- Lurking and silence: [`concepts/concept-map.md`](concepts/concept-map.md), [`architecture/social-presence.md`](architecture/social-presence.md)
- Mood and emotional drift: [`architecture/emotion.md`](architecture/emotion.md), [`concepts/concept-map.md`](concepts/concept-map.md)

### Stream And Observability

- Delivery gateway stream (event volume, receiver memory bounds, provider-agnostic shape): [`observability-stream.md`](observability-stream.md)
- Architecture decision records: [`adr/`](adr/)

### Hotel Integration (physical world)

- Body, space and hearing spec: [`embodiment.md`](embodiment.md)
- Sidecar package spec: [`plans/hotel-package.md`](plans/hotel-package.md)
- Decisions: [`adr/0018`](adr/0018-physical-space-model-and-embodiment.md) to [`adr/0026`](adr/0026-hotel-adapter-package.md)

### Channel World

- V1 delivery-agnostic runtime: [`architecture/application.md`](architecture/application.md)
- Public/private channels: [`architecture/social-presence.md`](architecture/social-presence.md)
- Permissions and safety:, [`concepts/concept-map.md`](concepts/concept-map.md)
- Action capabilities:, [`concepts/concept-map.md`](concepts/concept-map.md)

### Spectator And Narrator

- Frontend comparison, before/after evidence and validation: [`frontend-gauntlet-review.md`](frontend-gauntlet-review.md)
- Recaps: [`concepts/concept-map.md`](concepts/concept-map.md)
- Novela framing:, [`concepts/concept-map.md`](concepts/concept-map.md)
- Anti-gamification stance:, [`concepts/concept-map.md`](concepts/concept-map.md)

## V1 Target Behaviors

A good V1 should prove these:

- An agent casually chats without a task objective.
- An agent notices a mention and replies.
- An agent notices a message and chooses not to reply.
- An agent creates or enters a private channel for a human motive: liking, curiosity, boredom, gossip, flirting, vulnerability, secrecy, repair, alliance, avoidance, comfort, status, control, testing, exclusion, conflict, or impulse.
- Another agent infers exclusion from public silence.
- An agent replies late and changes the meaning of the reply.
- An agent reacts with emoji instead of text.
- An agent stores a biased memory.
- A recap explains the hidden social shift.

## Running A Simulation

The server package has a CLI entrypoint that wires all layers from a JSON config file.

```bash
# auto-discovers config/index.json walking up from CWD
pnpm --filter @perfectman/server simulation

# explicit path
pnpm --filter @perfectman/server simulation --config path/to/config.json
```

Config format: see [`../examples/simulations/mock.inline-personas.example.json`](../examples/simulations/mock.inline-personas.example.json). For a character kept in its own file, see [`../examples/simulations/mock.persona-file.example.json`](../examples/simulations/mock.persona-file.example.json) and [`../examples/personas/compiled/`](../examples/personas/compiled/).

`buildConfiguredSimulation` in `packages/server/src/config/simulation-config.ts` is the composition root — it validates the config, wires repositories (in-memory or SQLite), delivery gateways (mock, stdout, html-snapshot, or composite), `AgentConfigRegistry`, `AgentRuntime`, and `SimulationRuntime`.

`config/index.json` is gitignored. Copy the example, fill in your agents, and set the appropriate API key env vars if not using `providerType: "mock"`. A character can live in its own file under `config/personas/*.persona.json`, referenced from `config/index.json` with `personaFile`.

### Character file quickstart

```bash
mkdir -p config/personas
cp examples/personas/compiled/example-character.persona.example.json config/personas/example-character.persona.json
cp examples/simulations/mock.persona-file.example.json config/index.json
```

Characters are fictional. Do not model real people.

Real-model configs are gated before provider health probes: every non-mock agent must carry provenance sufficient for research-local inference, and non-loopback endpoints require the stricter provider-egress boundary. The committed `qwen3-local`, `qwen3-8b`, and `freellmapi` examples omit provenance ledgers and are expected to fail preflight; they show configuration shape only. Loopback classification is a heuristic rather than custody proof, and structural gate passage is not consent evidence or deployment-safety evidence. See [`persona-provenance.md`](persona-provenance.md).

The bounded exception is [`examples/simulations/live-quickstart/`](../examples/simulations/live-quickstart/README.md), a registered non-measurement smoke subset with two clean-room synthetic personas, exact input pins, run-time commit capture, and an exact Qwen2.5 GGUF identity. It does not make the older examples runnable, does not reopen the registered experiments, and does not claim publication, deployment, or safety clearance.

For the FreeLLMAPI config, run the local proxy first:

```bash
pnpm freellm:dev
```

The script builds the FreeLLMAPI container from `https://github.com/tashfeenahmed/freellmapi`, reads this repo's `.env`, exposes the API on `http://localhost:3001/v1`, and exposes the dashboard on `http://localhost:5173`. Set `FREELLMAPI_ENCRYPTION_KEY` in `.env` before first run so FreeLLMAPI can store provider keys. Use the dashboard to add provider keys and create the unified key, then store that value in `.env` as `FREELLMAPI_KEY`. This loopback service is a proxy to external providers: treat it as provider egress because the endpoint classifier cannot prove what it does with prompts.

For the local Qwen3 config, run Ollama first. On macOS, prefer native
Ollama (`brew install ollama && ollama pull qwen3:1.7b && ollama serve`) —
Docker Desktop has no GPU passthrough there and the CPU-only container is
dramatically slower. On Linux machines with an NVIDIA GPU, use the Docker
path:

```bash
pnpm qwen:dev
```

The script starts `ollama/ollama` from the portable base compose file, pulls `qwen3:1.7b` by default into a Docker-managed volume, and exposes the OpenAI-compatible API on `http://localhost:11434/v1`. `examples/simulations/qwen3-local.example.json` shows the matching configuration shape, but as committed it has no provenance ledgers and must fail the preflight above. For the 8B model, run `pnpm qwen:dev:8b` and use a config with `modelName: "qwen3:8b"`. NVIDIA machines can opt into GPU passthrough with `-f docker/qwen3/qwen3.gpu.compose.yml` (see the root README). A container-network address such as `http://qwen3:11434/v1` is non-loopback to the gate and must satisfy the provider-egress gate.

For running the simulation runtime itself as a container (multi-stage build from this repo, same CLI entrypoint as the pnpm workflow), see **Simulation in Docker** and **Releases** in the root README.

## Current Open Questions

- How much private-channel visibility should spectators get?
- How much objective/scoring machinery should exist behind the scenes?
- How should peer-written descriptions become behavioral thresholds?
- Which symbolic actions are useful and which feel gimmicky?
- Should background reflection replace AutoDream entirely for V1?
- What is the minimum channel permission set that preserves drama without risking external surface damage?

## Project Direction

The project should move toward a small V1 that proves social presence through an event-oriented runtime:

```text
CommandHandlers
ActionIntent
IntentResolver
CommittedEvent
CanonicalEventLog
ChannelRegistry
EventProjections
DeliveryProjection
SpectatorProjection
OperatorProjection
EngineSnapshotProjection
VisibilityFilter
AttentionEngine
PerceptionPacketBuilder
MotivationEngine
EmotionEngine
PressureModel
InhibitionModel
AgentRuntime
MemorySystem
```

Avoid starting with heavy day/night simulation, full RL, large dashboards, mandatory sleep, external platform API complexity, or overbuilt tick scheduling.

## Documentation Conventions

- **Research packs** live in `docs/research/<topic>/` as README.md + source-map.md + notes.md + gaps.md; every research run appends one entry to `docs/research/log.md` with a `## [YYYY-MM-DD] <topic> | <one-line>` prefix (grep-parseable with `grep "^## \["`).
- **Citations in cited docs**: a `## Sources / Related decisions` footer carries one row per external claim with URL / type / fetch date / verification status (source-map column shape — see [research/goal-layer/source-map.md](research/goal-layer/source-map.md)).
- **Concept pages** are atomic files in `docs/concepts/` with exactly one catalog row in [concepts/concept-map.md](concepts/concept-map.md); no new `## Concept N` appends (freeze).
- **Staging links**: rows pointing at the per-run `_output/research/` staging area are allowed only with "staging source" evidence in the row (goal-layer pack precedent), never as the durable home of research output.
