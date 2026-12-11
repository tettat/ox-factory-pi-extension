Windows Connector SDK, vendored from the first-party desktop **0.1.14** package
(`win-unpacked/resources/desktop-tools`). The shipped entry
`connector-mirror-bridge.cjs` has SHA-256
`b2282e742c9fc9f6d25cae1fc5a5c9f04da3197a9f41be76048fe64cf70133ef`.
No dependencies from npm, no desktop profile files.

| Shipped here | Desktop source under desktop/ |
|---|---|
| index.cjs | scripts/connector-mirror-bridge.cjs |
| src/service/channel.cjs | src/service/channel.cjs |
| src/service/profile-key.cjs | src/service/profile-key.cjs |
| src/core/errors.cjs | src/core/errors.cjs |

The four files are byte-for-byte copies of the corresponding packaged files.
Update them together, then run `node mobile/mirror-cdp.integration.cjs
<desktop-source-directory> --relay --guest-asar <resources/app.asar>` to
compare all four to the package and test against its actual guest implementation.
The Connector only requests its own existing DPAPI current-user key. No
browser port, employee key, or code supplied by a web page is needed.
