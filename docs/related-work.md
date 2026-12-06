# Related work and positioning

Round-17 verification note: citations below were selected from the lane source map and are scoped to what they support. They are not evidence that Perfectman is validated, human-like, or socially correct.

| Work | Year | What it supports here | What it does not support |
|---|---:|---|---|
| [Bates, “The Role of Emotion in Believable Agents”](https://doi.org/10.1145/176789.176803) | 1994 | Emotion and visible behavior have long been treated as part of believable agents. | Does not anticipate this repository's decision-gate measurement. |
| [Russell, “A circumplex model of affect”](https://doi.org/10.1037/h0077714) | 1980 | Valence/arousal affect representation ancestry. | Does not validate this implementation. |
| [Marsella & Gratch, “EMA: A process model of appraisal dynamics”](https://doi.org/10.1016/j.cogsys.2008.03.005) | 2009 | Appraisal-driven affect architecture ancestry. | Does not use chat attention gates or measure writer veto. |
| [Dias et al., “FAtiMA Modular”](https://link.springer.com/chapter/10.1007/978-3-319-12973-0_3) | 2014 | Modular affective-agent architecture ancestry. | Does not establish Perfectman's causal claims. |
| [Lim et al., “Creating adaptive affective autonomous NPCs”](https://link.springer.com/article/10.1007/s10458-010-9161-2) | 2012 | Game NPC affect adaptation context. | No support for human-like silence. |
| [Park et al., “Social Simulacra”](https://arxiv.org/abs/2208.04024) | 2022 | Generative multi-agent social simulation context. | No deterministic consult-equal gate comparison. |
| [Meta FAIR Diplomacy Team, Cicero](https://doi.org/10.1126/science.ade9097) | 2022 | Strategic language-agent milestone. | Different domain and objective. |
| [Park et al., “Generative Agents”](https://arxiv.org/abs/2304.03442) | 2023 | LLM agents with memory/reflection in social simulations. | Does not isolate a pre-action decision gate. |
| [Vezhnevets et al., “Concordia”](https://arxiv.org/abs/2312.03664) | 2023 | Agent-based social simulation framework context. | Does not subsume this repository's specific causal design. |
| [Wang et al., “Humanoid Agents”](https://aclanthology.org/2023.emnlp-demo.15/) | 2023 | Human-inspired agent state context. | Does not validate personas or human-likeness here. |
| [Li et al., “CAMEL”](https://arxiv.org/abs/2303.17760) | 2023 | Multi-agent LLM cooperation context. | Not a decision-veto replication. |
| [Wang et al., “Voyager”](https://arxiv.org/abs/2305.16291) | 2023 | LLM-agent environment interaction context. | Different embodied/task domain. |
| [Liu et al., “AgentBench”](https://arxiv.org/abs/2308.03688) | 2024 | Agent benchmark context. | Does not measure this mechanism. |
| [Zhou et al., “SOTOPIA”](https://arxiv.org/abs/2310.11667) | 2024 | Social interaction evaluation context. | Does not establish social correctness of silence. |
| [Sap et al., “SocialIQA”](https://arxiv.org/abs/1904.09728) | 2019 | Social commonsense evaluation context. | Not an interactive causal replication. |
| [Piao et al., “AgentSociety”](https://arxiv.org/abs/2502.08691) | 2025 | Large-scale agent society context. | Does not prove this architecture novel in all respects. |

## Bounded positioning claim

Perfectman explores a chat-specific hybrid in which a deterministic attention/emotion/pressure/inhibition gate decides whether an agent is consulted or remains silent, and an LLM writes only after the gate chooses action. This claim is architectural and scoped to the implementation; it is not a universal novelty claim.

## Bounded empirical claim

In one small local model, a preregistered sampled test found bounded support that the hold gate changes holder speech; a second small model did not meet the registered rule. This does not show that silence is socially correct or human-like.

## Bounded mock claim

Offline bench numbers measure the engine under a deterministic mock provider and are regression evidence only; they are not language-model behavior evidence.

## Not claimed

No claim is made that the personas are real people, that synthetic personas are psychologically valid, that silence is socially correct, that the architecture is novel in every respect, or that mock-provider benchmarks measure model quality.
