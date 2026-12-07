# CodeCraft Flash SDK

Go native and browser WebAssembly use the Rust core for ESP programming. Ship a single Rust programming engine. Remove superseded engines and ABI entry points when replacing them. Keep protocol decisions, device error classification and write recovery in the core. Bindings own host-specific failures such as cancellation, browser capabilities and serial access.

## SDK errors

- For device operations and offline planning, return a stable error code, operation stage and safe human-readable message. Include the flash address when known, including address zero. Classify failures where the SDK has the facts. Never derive an error code or a retry decision from message text.
- Preserve the primary failure when cleanup or reset also fails. Return exactly one JSON envelope member, `result` or structured `failure`. Expose structured errors through Go `errors.As` and the exported TypeScript `FlashError`.
- Keep diagnostics and returned errors consistent. Terminal log events retain their lifecycle codes and carry the specific failure code separately. Messages exposed by the SDK must exclude configuration values, credentials and raw serial responses.
- For a change to error semantics, exercise the native and WASM SDK boundaries. Check codes, stages and relevant addresses, cancellation semantics, cleanup failures and existing success paths. Rebuild the shipped native archives and WASM when changing the core.

## SDK releases

- Publish every SDK release to the public npm registry as `@seeed-studio/codecraft-flash`. Match the version in `web/package.json` and its lockfile to the GitHub release tag and the Go module tag (`vX.Y.Z` and `go/vX.Y.Z`).
- Run `npm pack` in `web/`. Test the packed archive and publish that archive with `npm publish <archive.tgz> --access public --registry=https://registry.npmjs.org`. Use the `latest` dist-tag for a stable release and `next` for a prerelease. Use the same tested archive for any GitHub Release attachment.
- Before reporting a release complete, check the published version, dist-tag and `dist.integrity` against the tested archive. Install the exact version by package name in a clean consumer project and verify the SDK import, worker and WASM. If authentication or publication fails, report npm publication as pending.
- In user-facing READMEs and usage guides, use `npm install @seeed-studio/codecraft-flash`. In version-specific release notes, use `npm install @seeed-studio/codecraft-flash@X.Y.Z`.
