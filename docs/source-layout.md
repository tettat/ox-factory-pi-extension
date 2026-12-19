## Source layout

- Root: Pi extension, unified employee kernel, provider adapters, and web dashboard.
- `desktop/`: Electron desktop client (0.1.30-accounts.11 source baseline).
- `android/`: Kotlin/Compose client (version code 44), with build instructions in [android/README.md](../android/README.md).
- `mobile/`: Hub, relay and connector sources; `second-pc/` is the separate connector distribution source.

This branch contains source, not new signed installers. Use your own Hub, local credentials, and runtime configuration. Do not copy or commit `.pi`, signing files, active session records, or generated installers.
