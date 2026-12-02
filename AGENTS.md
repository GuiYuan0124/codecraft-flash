# CodeCraft Flash SDK

Go native and browser WebAssembly use the Rust core for ESP programming. Ship a single Rust programming engine. Remove superseded engines and ABI entry points when replacing them. Keep protocol decisions, device error classification and write recovery in the core. Bindings own host-specific failures such as cancellation, browser capabilities and serial access.

## SDK errors

- For device operations and offline planning, return a stable error code, operation stage and safe human-readable message. Include the flash address when known, including address zero. Classify failures where the SDK has the facts. Never derive an error code or a retry decision from message text.
- Preserve the primary failure when cleanup or reset also fails. Return exactly one JSON envelope member, `result` or structured `failure`. Expose structured errors through Go `errors.As` and the exported TypeScript `FlashError`.
- Keep diagnostics and returned errors consistent. Terminal log events retain their lifecycle codes and carry the specific failure code separately. Messages exposed by the SDK must exclude configuration values, credentials and raw serial responses.
- For a change to error semantics, exercise the native and WASM SDK boundaries. Check codes, stages and relevant addresses, cancellation semantics, cleanup failures and existing success paths. Rebuild the shipped native archives and WASM when changing the core.
