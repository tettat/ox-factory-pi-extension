# Kaggle Connector (`kaggle`)

Wraps the official Kaggle CLI (`kaggle 2.2.5`) installed in an isolated virtual environment (`F:\tools\kaggle-cli\venv`) for OxFactory workers.

## Security & Operational Boundaries

- **Zero secrets in repo, config, manifest, or logs**: Authentication stays strictly inside `%USERPROFILE%\.kaggle\` (OAuth, `access_token`, or `kaggle.json`) or the operator's `KAGGLE_API_TOKEN` environment variable. Output is redacted for tokens/keys/emails.
- **Allowlisted workspaces only**: Downloads target `<workspace>/data/<competition>/`, private dataset pushes target `<workspace>/artifacts/datasets/<name>/`, and notebook pushes target `<workspace>/notebooks/<notebook>/`.
- **Private datasets by default**: `dataset-push` never passes `--public`.

## One-time Operator Login & Approval

1. Log in to Kaggle using the helper script `F:\tools\kaggle-cli\登录Kaggle.cmd` (or run `& "F:\tools\kaggle-cli\venv\Scripts\kaggle.exe" auth login` in PowerShell).
   - For the **Name That LLM** competition, also make sure you have clicked **Join Competition / Accept Rules** on `https://www.kaggle.com/competitions/example-competition`.
2. Inspect and enable the proposed `kaggle` manifest:

   ```powershell
   node "./connector-cli.mjs" inspect --workers-dir "./.pi/workers" --id kaggle
   node "./connector-cli.mjs" enable --workers-dir "./.pi/workers" --id kaggle --sha256 <SHA256>
   ```

## Employee Usage (After Login & Approval)

```powershell
# Verify auth & weekly GPU/TPU quota
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id kaggle --action auth-check

# Inspect files & download competition data into C:/work/example-competition
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id kaggle --action files --json '{"competition":"example-competition"}'
node "./connector-cli.mjs" run --workers-dir "./.pi/workers" --id kaggle --action download-data --json '{"workspace":"example-competition","competition":"example-competition"}'
```
