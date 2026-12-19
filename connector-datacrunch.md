# DataCrunch #2 connector

The v1 proposal is read-only. The CLI commands were checked against the [official Crunch CLI](https://github.com/crunchdao/crunch-cli/blob/master/crunch/cli.py); a source check does not mean a particular installed CLI version or account has been verified.

## One-time setup by the device operator

1. Approve only the exact manifest SHA from `node factory-extension/connector-cli.mjs inspect --id datacrunch` after reviewing the launcher and its installed path. Use the native `enable --id datacrunch --sha256 <reviewed-sha>` command. Proposing a manifest does not enable it.
2. Install/review an official Crunch CLI version that supports the actions. Initialize one separate workspace per approved slot using the official setup flow. Use the official `--no-data --no-model` setup options where applicable; the connector never downloads market data or weights. Authenticate out of band under an operator-controlled OS identity. Never put tokens or cookies in this repository, workspace examples, manifest, arguments passed by employees, or factory messages.
3. Place `%LOCALAPPDATA%/OxFactory/DataCrunch/workspaces.json` under operator-controlled access. The file contains paths and expected project names only, not credentials. Example shape:

   ```json
   {
     "version": 1,
     "executable": "F:/operator-tools/crunch/Scripts/crunch.exe",
     "slots": {
       "fixed": {
         "project": "jiuyan-gru-feedback",
         "cwd": "F:/operator-workspaces/datacrunch-2/fixed"
       }
     }
   }
   ```

   Do not give workers access to the operator's configuration or native credential files. If staff and operators run as the same OS identity, the current device connector is not a credential isolation boundary; use an isolated operator service/account before enabling account-scoped actions on a shared device.

4. Run `competition-info`, then `account-check` for each mapped slot from the actual employee entry point; verify the returned project identity, then `quota`, `submission-list`, `run-list` and `run-status`. Test an unmapped slot as a negative case. The launcher verifies competition and project before private reads and returns only safe structured fields. Unexpected CLI output fails closed; no scraping of raw traces or browser redirects. An unavailable score is `null`, never zero. The v1 CLI does not establish public/private round classification from `run-list`; use an authenticated, verified round field before assigning that label.

## Employee commands after approval

```powershell
node factory-extension/connector-cli.mjs run --id datacrunch --action competition-info
node factory-extension/connector-cli.mjs run --id datacrunch --action account-check --json '{"slot":"fixed"}'
node factory-extension/connector-cli.mjs run --id datacrunch --action run-status --json '{"slot":"fixed","run-id":137529}'
```

## Write phase (v2 account-scoped controlled actions — enabled)

In addition to read-only actions (`whoami`, `competitions`, `projects`, `project-quota`, `project-submissions`, `project-runs`, `project-run-status`, `project-selection`, `project-runtimes`, `project-run-summary`), the v2 account-scoped bridge (`F:\tools\crunch-cli\crunch-account-bridge.py`) supports controlled CLI write actions using the operator's isolated API key (`%LOCALAPPDATA%\OxFactory\DataCrunch\api_key`), eliminating browser cookie expirations:

- `project-push` (`competition`, `project`, `stage`, `artifact`): resolves `<artifact>.zip` strictly inside an operator-allowlisted `stagingDirs[stage]` in `%LOCALAPPDATA%\OxFactory\DataCrunch\config.json` (never arbitrary paths), verifies `main.py`, `requirements.txt`, and an authorized `ROOT_PLATFORM_VALIDATION_RELEASE.json` (`authorized: true`, `not_a_release: false`), uploads exact bytes via `crunch` API without altering selection, and returns `submission` + `requirements_sha256`.
- `project-run-create` (`competition`, `project`, `submission`, `runtime`): hard-blocks GPU and non-`AVAILABLE` / requestable / paid runtimes (`gpu_count == 0`, `gpu_model is None`, `status == AVAILABLE`, e.g., `aws-cpu` / `Powerful`), creates a Run with `train_frequency=1, force_first_train=True`.
- `project-run-summary` (`competition`, `project`, `run-id`): parses only safe `SDK_*` timing telemetry (`first_cold_seconds`, `warm_seconds_list`, `train_count`, `infer_count`) plus `displayed_score` and error category tags.
- `project-run-select` (`competition`, `project`, `run-id`, `expected-current-run-id`): compare-and-set selection guard requiring `current_run_id == expected_current_run_id` and target `status == COMPLETED && success == True`, then verifies live selection readback.
