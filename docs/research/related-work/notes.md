# Related Work Notes

Atomic paraphrased findings behind the comparison table. Each bullet names the source-map row it relies on. These are implementation facts in the cited primary sources, not verdicts about the systems' overall quality.

## Generative Agents / Smallville

- The sandbox loop advances in time steps; each agent emits a natural-language action statement that the sandbox translates into world movement/state. (Generative Agents)
- When an interaction starts, dialogue utterances are conditioned on the participants' memories about each other and the current dialogue history. The recipient can decide whether to respond, but the paper does not elevate silence into a separately measured action class. (Generative Agents)
- The memory stream is a comprehensive natural-language record of experience. Retrieval combines relevance, recency, and importance; reflection synthesizes higher-level inferences; planning turns those into action plans. (Generative Agents)
- Evaluation has two layers named in the paper: a controlled interview study ranked by human evaluators across ablations, and an end-to-end two-day sandbox analysis of information diffusion, relationship formation, and coordination. (Generative Agents)

## CAMEL

- CAMEL's core interaction is task-oriented role play between an AI user and an AI assistant. The user gives instructions and the assistant responds until the user decides the task is done. (CAMEL)
- The paper uses explicit termination controls, including `<CAMEL_TASK_DONE>`, role-reversal detection, token limits, and a maximum number of messages. These controls end a conversation rather than representing silence as one turn's social move. (CAMEL)
- The framework described in the primary text does not introduce a persistent autobiographical memory stream. Its continuity inside an episode is the conversation/context itself. (CAMEL)
- Its evaluation agenda is task and cooperation oriented: cooperation analyses, generated datasets, agent evaluation, GPT-4 chatbot evaluation, and HumanEval variants. (CAMEL)

## SOTOPIA

- SOTOPIA explicitly uses round-robin turns: agent 1 acts, then agent 2, and so on. Episodes end when an agent leaves or the turn limit is reached. (SOTOPIA)
- Agents can speak, use non-verbal communication, take a physical action, choose `none`, or leave. The paper says `none` can express silence or allow another agent to finish. (SOTOPIA)
- SOTOPIA scenarios contain shared context plus private information/goals visible only to the relevant agent. This is asymmetric information, not a separate private channel object with membership semantics. (SOTOPIA)
- SOTOPIA-Eval scores episodes along seven dimensions: goal completion, believability, knowledge, secret keeping, relationship, social rules, and financial/material benefits. It also compares model-based evaluation with human evaluation. (SOTOPIA)

## AgentSims

- AgentSims is presented as open-source infrastructure for building task-based evaluations in an artificial town, not as one fixed social-turn protocol. (AgentSims)
- Its support mechanisms are pluggable: planning, memory, and tool-use systems. The memory system stores daily memories as embeddings in a vector database and retrieves relevant prior experience when needed. (AgentSims)
- Example uses include embedding a subject model as a participant among stronger baseline agents and appointing a subject model as mayor to test long-term planning/organization. (AgentSims)

## Concordia

- Concordia uses a Game Master inspired by tabletop role-playing games. Agents state intended actions in natural language; the Game Master translates them into outcomes and checks plausibility in grounded worlds. (Concordia)
- The appendix describes two turn modes: agents acting one after another, and a quasi-simultaneous timestep in which all players act with respect to the main clock but still in a specific order. (Concordia)
- Concordia agents use LLM calls mediated by a component system and associative memory retrieval; the architecture distinguishes long-term memory from working memory. (Concordia)
- The paper positions the library for grounded agent-based modeling, synthetic user studies, data generation/service evaluation, sequential social-dilemma experiments, and psychological-model implementations. It does not present a single silence/private-channel behavior benchmark. (Concordia)

## Perfectman local facts used for positioning

- `resolveDecision` owns `needsLLM`: every `act` consults the model, delay/no-op/memory-only outcomes do not. Direct address can lift delay-favoring inhibitions, but not no-op-favoring inhibitions. A merely low urge without address, salient foreign event, or initiative becomes silence. (local: `packages/engine/src/decision/resolve-decision.ts`)
- `private_channel` is a typed channel variant, and the scenario registry has expected signals for private-channel creation/use. (local: `packages/shared/src/channel/channel.types.ts`, `packages/shared/src/scenarios/scenario.types.ts`)
- Memory records include episodic, relationship, self, social-theory, pending-intention, and emotional-residue types, with emotional tone, confidence, intensity, and unresolved state. (local: `packages/shared/src/memory/memory.types.ts`)
- The sampled decision-gate result is mixed: Qwen2.5-1.5B passes both registered primary contrasts on the sampled scenes; Llama-3.2-1B does not. Those primary contrasts do not hold holder-consult exposure constant, and no consult-rate-matched random-decision arm exists, so consult opportunity remains a confound. Both models carry the frozen scene-validity caveat, and the report reads the pair as mixed bounded evidence rather than model-general support. (local: `experiments/decision-gate/sampled/RESULTS.md`)
