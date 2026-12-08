# Simulation Examples

Copy a mock example to `config/index.json` and edit locally. The real-model files are configuration-shape references as committed, not directly runnable quickstarts.

- `mock.inline-personas.example.json` — in-memory simulation with personas embedded directly in the config.
- `mock.persona-file.example.json` — in-memory simulation loading a compiled persona file from `config/personas/`.
- `freellmapi.example.json` — configuration-shape example for a FreeLLMAPI-compatible provider. It has no provenance ledgers and is preflight-blocked for real-model use.
- `qwen3-local.example.json` — configuration-shape example for a local Qwen/Ollama provider. It has no provenance ledgers and is preflight-blocked for real-model use.
- `qwen3-8b.example.json` — configuration-shape example for a Qwen/Ollama-compatible provider. It has no provenance ledgers and is preflight-blocked for real-model use.

Recommended local command:

```bash
mkdir -p config/personas
cp examples/simulations/mock.persona-file.example.json config/index.json
cp examples/personas/compiled/example-character.persona.example.json config/personas/example-character.persona.json
```
