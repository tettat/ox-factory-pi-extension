# Google Colab Connector (`colab`)

This connector wraps the operator-installed official Google Colab CLI (`google-colab-cli`) so OxFactory workers can manage remote Colab CPU/GPU/TPU runtimes and run project compute workloads without running heavy training locally or accessing raw OAuth credentials.

## Security & Operational Boundaries

- **Zero credentials in config, manifest, or logs**: OAuth2 tokens remain strictly inside the operator's isolated `stateHome` managed via the official `colab` CLI. Output is ANSI-stripped and redacted for tokens/emails.
- **Allowlisted workspaces only**: Callers pass a `workspace` slug (e.g., `example-workspace`), never arbitrary local paths or shell strings.
- **Reviewed per-action timeouts**: Long-running actions (`new-session`, `install-reqs`, `exec-job`, `run-job`) declare explicit `timeoutMs` values locked into the manifest's SHA-256 approval hash.
- **Guaranteed teardown on ephemeral jobs**: `run-job` allocates an isolated named session (`ox-<ws>-<job>-...`) and always runs `colab stop` in `finally`, recording `teardownConfirmed` and artifact SHA-256 hashes in `<workspace>/runs/<job>/<runId>/receipt.json`.

## One-time Operator Setup

1. Ensure the official Google Colab CLI is installed and authenticated in an isolated state home (already present on this device at `%LOCALAPPDATA%\OxQuantumColabCli-0.8.0`).
2. Review `%LOCALAPPDATA%\OxFactory\Colab\config.json` (contains only local paths and allowlisted workspace slugs, zero secrets):

   ```json
   {
     "version": 1,
     "executable": "C:/tools/colab/venv/Scripts/colab.exe",
     "stateHome": "C:/work/colab-state",
     "workspaces": {
       "example-workspace": "C:/work/example-workspace"
     }
   }
   ```

3. Inspect the proposed manifest and approve its exact SHA-256:

   ```powershell
   node "./connector-cli.mjs" inspect --workers-dir "./.pi/workers" --id colab
   node "./connector-cli.mjs" enable --workers-dir "./.pi/workers" --id colab --sha256 <SHA256>
   ```

## Employee Usage (After Approval)

```powershell
# Read-only balance and session checks
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id colab --action usage
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id colab --action sessions

# Run an ephemeral named job from <workspace>/configs/colab-jobs.json (auto-stops VM)
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id colab --action run-job --json '{"workspace":"example-workspace","job":"smoke-check"}'

# Persistent GPU session workflow
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id colab --action new-session --json '{"session":"ntl-gpu1","accelerator":"t4","memory":"standard"}'
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id colab --action exec-job --json '{"session":"ntl-gpu1","workspace":"example-workspace","job":"smoke-gpu"}'
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id colab --action stop-session --json '{"session":"ntl-gpu1"}'
```
