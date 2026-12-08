# Simulation Examples

Copy a mock example to `config/index.json` and edit locally. The older real-model files are configuration-shape references as committed, not directly runnable quickstarts. The only registered real-model smoke path is the small non-measurement subset in `live-quickstart/`; it uses separate clean-room synthetic personas and an exact hash-pinned local GGUF server.

- `mock.inline-personas.example.json` — in-memory simulation with personas embedded directly in the config.
- `mock.persona-file.example.json` — in-memory simulation loading a compiled persona file from `config/personas/`.
- `live-quickstart/` — registered non-measurement local-research smoke subset. Its manifest pins the personas, config, documentation, serving script, commit-capture rule, and exact Qwen2.5 GGUF identity. It is not a benchmark or deployment-safety claim.
- `freellmapi.example.json` — configuration-shape example for a FreeLLMAPI-compatible provider. It has no provenance ledgers and is preflight-blocked for real-model use.
- `qwen3-local.example.json` — configuration-shape example for a local Qwen/Ollama provider. It has no provenance ledgers and is preflight-blocked for real-model use.
- `qwen3-8b.example.json` — configuration-shape example for a Qwen/Ollama-compatible provider. It has no provenance ledgers and is preflight-blocked for real-model use.

Recommended local command:

```bash
mkdir -p config/personas
cp examples/simulations/mock.persona-file.example.json config/index.json
cp examples/personas/compiled/example-character.persona.example.json config/personas/example-character.persona.json
```
