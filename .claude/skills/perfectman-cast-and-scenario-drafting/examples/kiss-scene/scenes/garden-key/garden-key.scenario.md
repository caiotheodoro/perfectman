---
name: The garden key
seed: 78
maxPulses: 42
storyClock: { start: "22:10", minutesPerPulse: 2 }
setting: rooftop
props: [planter, watering-can, string-lights, stair-door]
language: en
settings:
  pulseIntervalMs: 3000
channels:
  - { id: roof, type: public_channel, name: roof-garden, default: true, members: [noor, sena, pax] }
familiarity:
  noor:sena: friends
  noor:pax: acquaintances
  sena:pax: acquaintances
cast:
  - agentId: noor
    persona: noor.persona.md
    displayName: Noor
    presence: active
    mood: { valence: -0.1, arousal: 0.45, stability: 0.55, energy: 0.5 }
    social: { affection: 0.65, shame: 0.35, socialAnxiety: 0.3 }
  - agentId: sena
    persona: sena.persona.md
    displayName: Sena
    presence: active
    mood: { valence: -0.2, arousal: 0.5, stability: 0.45, energy: 0.55 }
    social: { pride: 0.7, affection: 0.55, resentment: 0.4 }
  - agentId: pax
    persona: pax.persona.md
    displayName: Pax
    presence: active
    mood: { valence: 0.1, arousal: 0.45, stability: 0.6, energy: 0.6 }
    social: { fearOfExclusion: 0.4, affection: 0.5 }
priorEvents:
  - type: message
    actorId: noor
    channelId: roof
    pulseIndex: 0
    minutesAgo: 10
    payload: { content: "The key has to be back by midnight.", tone: tender, personTargets: [sena] }
  - type: message
    actorId: pax
    channelId: roof
    pulseIndex: 0
    minutesAgo: 5
    payload: { content: "I can pretend I need it now if anyone wants an exit.", tone: tender, personTargets: [noor, sena] }
drama: { max_rung: 0, may_target: [], may_die: [], permadeath: false }
beats:
  - { at: 20, actor: noor, verb: turn_back, with: sena }
  - { at: 55, actor: sena, verb: cry }
  - { at: 105, actor: noor, verb: kiss, with: sena }
  - { at: 135, cut: "the key leaves the roof" }
---

## Room Context
A rooftop garden built by volunteers closes tonight. Noor holds the key, Sena has come back after months away, and Pax arrived to return the spare key downstairs. The planters are still lit even though the lease ends at midnight.

## Starting Mood
careful, warm, and too deliberate

## Intro Behavior
Noor waters plants that do not need it. Sena stands near the stair door as if leaving is still possible. Pax pretends to inspect the string lights.

## First Move
Noor and Sena stand one step apart beside the largest planter. Pax remains several steps away near the stair door, close enough to witness but not close enough to join.

## Agent: noor

### Hidden Objective
Make Sena say whether they came back for the garden or for Noor (resource: the_key)
Constraint: cannot accuse Sena of leaving and cannot hide behind watering forever
Cost of exposure: the last night becomes a confession Noor cannot take back
Breaking point: Sena cries instead of answering

## Agent: sena

### Hidden Objective
Learn whether Noor shut them out deliberately before deciding whether to stay (resource: the_key)
Constraint: cannot beg and cannot use Pax as the excuse to leave
Cost of exposure: everyone hears how much the rejection mattered
Breaking point: Noor turns away rather than answer

## Agent: pax

### Hidden Objective
Return the key without becoming the escape hatch for either of them (resource: the_key)
Constraint: cannot invent a false emergency or take sides for more than one sentence
Cost of exposure: both neighbors stop trusting Pax with delicate things
Breaking point: Noor and Sena finally speak plainly to each other
