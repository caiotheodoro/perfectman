# Scenario Authoring

This is the authoring input contract used by the web runner. It is not a new runtime layer: the same Markdown compiles through the same side-effect-free compiler whether it is uploaded, picked as a preset, or written in the form.

## Package and API boundary

- For authors, the supported input is Markdown: one `*.scenario.md` plus the `*.persona.md` files its cast references. A cast entry may name either the uploaded filename or the `personaId` inside the file. Bundled examples live in [`../examples/presets/`](../examples/presets/).
- For embedders inside this monorepo, the narrow entry point is `@perfectman/server/hotel`. Its `compileRunInputs(inputs, context)` function accepts inputs of `{ kind: "markdown", personas, scenario }` or `{ kind: "raw-json", config }`, plus caller-supplied `{ llm, simulationId }` context, and returns a validated config, seeds, diagnostics, and a summary. The function performs no filesystem or network I/O (`packages/server/src/authoring/compile-run-inputs.ts`).
- `compilePersonaMarkdown` is exported from the same entry point for single-file checks. `compileScenarioMarkdown` is an internal implementation detail reached through `compileRunInputs`; it is not a separate package export.
- `@perfectman/server` is private and versioned `0.0.0` in this repository. This is a source-level boundary for local embedding, not a stable npm/semver API.
- Engine internals are not the authoring API. Scenario authors should not import decision, pressure, inhibition, memory, or resolver internals to write a scene.

## Fastest path

1. Run `pnpm build && pnpm web` and open `http://localhost:4317`.
2. Choose **Write your own** in the web runner, or copy a bundled cast/scene folder under [`../examples/presets/`](../examples/presets/) and edit it.
3. Keep two to six characters for the guided web flow. Use fictional characters; do not model real people.
4. Read the compile preview before starting. Errors block the run; warnings tell you what was ignored, capped, defaulted, or mismatched.

## Persona file minimum

A persona file is YAML frontmatter plus Markdown sections. The compiler requires:

- frontmatter `personaId`, `displayName`, and `archetype`;
- a complete active `provenance` ledger;
- `## Identity` prose;
- at least one bullet under `## Voice`;
- at least three bullets under `## Style Examples`.

Useful optional frontmatter includes `language`, `writingStyle`, `calibrationFrom`, `chaosCap`, `sampling`, and `presence`. Structured sections such as `## Memories`, `## Pending Intentions`, and `## Triggers` must contain fenced YAML lists; prose there is ignored with a warning.

The provenance ledger is executable input validation, not evidence that a reviewer approved the character. For an invented character, use the shape shown in [`../packages/server/src/authoring/__tests__/fixtures/iris.persona.md`](../packages/server/src/authoring/__tests__/fixtures/iris.persona.md), with truthful authorship/date fields and `originKind: synthetic_original`. A real-person-derived character is not the supported authoring path. Never model a real user or private person, copy their chat/style evidence, or encode them as a manipulation target.

Shipped persona/scenario examples are inventoried in [`../provenance/persona-scenario-manifest.json`](../provenance/persona-scenario-manifest.json). The hash-pinned audit runs in `test:gate`; a covered file added or edited without updating the manifest fails closed. The bundled preset library is a restricted remediation library, not a clean-room quickstart. The clean-room authoring shapes are the drafting skill examples, and the registered local real-model smoke path is [`../examples/simulations/live-quickstart/`](../examples/simulations/live-quickstart/).


## Measurement scenarios are a different substrate

The Markdown/web path above is an authoring and interactive-run path. It intentionally inherits or defaults the engine calibration side of a persona through `calibrationFrom` / config inflation. That is acceptable for remediation inspection and interactive authoring, but it is **not** the provenance-clean measurement substrate.

For eval measurement scenes, `RoleplayScenario` may carry an explicit `personaBundle` (`packages/shared/src/scenarios/scenario.types.ts`). Each entry contains the complete engine `PersonaConfig` plus its `PersonaPack`; `ScenarioRunner` resolves cast ids exactly and fails closed on an unknown, aliased, or mismatched id. The legacy behavior bench passes `canonicalPersonaResolver()` explicitly at its call site. There is no longer a hidden first-canonical-persona substitution in the eval scenario runner.

The static starting shape is [`../templates/provenance-clean-measurement/`](../templates/provenance-clean-measurement/). It is a compile/resolution template only: no live outcome, no experiment registration, no publication/deployment clearance, and no behavioral evidence. Validate it after a build with:

```bash
node scripts/ci/check-measurement-template.mjs
```

## Scenario file minimum

A scenario file is YAML frontmatter plus Markdown sections. The compiler requires:

- `seed` as an integer;
- `channels` as a nonempty list, with members and exactly one default channel (if none is marked, the first becomes the default with a warning);
- `cast` as a list of `{ agentId, persona }` entries;
- `## Room Context` prose;
- `## Starting Mood` prose.

Common optional frontmatter:

```yaml
name: The cat on the roof
seed: 7
maxPulses: 24
language: en
storyClock: { start: "23:40", minutesPerPulse: 4 }
settings:
  pulseIntervalMs: 3000
channels:
  - { id: building, type: public_channel, name: building-aurora, default: true, members: [neide, tavo] }
  - { id: night_shift, type: private_channel, name: tavo+priya, members: [tavo, priya], createdBy: priya }
cast:
  - agentId: neide
    persona: neide.persona.md
    displayName: Dona Neide
    presence: active
    mood: { valence: -0.1, arousal: 0.8 }
priorEvents:
  - type: message
    actorId: neide
    channelId: building
    pulseIndex: 0
    minutesAgo: 25
    payload: { content: "Good evening, neighbors." }
```

`setting`, `props`, and `rooms` are presentation-only scene-look fields; the simulation does not read them as physical truth. `storyClock` is likewise a presentation clock. `priorEvents` must reference cast members and existing channels.

## Hidden objectives

Under `## Agent: <id>`, write `### Hidden Objective` when the character has private pressure. The first prose lines are the objective description. The compiler needs a scarce resource, either inline as `(resource: the_vote)` or as `Resource: the_vote`. Optional labelled lines are `Constraint:`, `Cost of exposure:`, and `Breaking point:`.

Two agents sharing the same resource id are in structural conflict. A constraint is what keeps the objective from becoming a simple announcement; without one the compiler warns that the objective is flavor text rather than pressure.

## What the compiler does with it

`compileRunInputs` compiles every persona, compiles the scenario, checks cross-references, assembles a `SimulationAppConfig`, validates it, and returns memory/prior-event seeds separately. It also returns a summary of agents, channels, language detection/inheritance, and which canonical persona supplied engine calibration. Starting a run compiles again; the preview is not a hidden mutable intermediate.
