# Contributing to OpenPlod

Start with an issue describing the user workflow, platform, and expected result. Small, focused pull requests are easier to verify. Desktop audio retention is the primary invariant; the Android companion must not discard an unacknowledged recording.

## Development

Install Bun, then run `bun install --frozen-lockfile` and `bun install --cwd web --frozen-lockfile`. Follow the [README](README.md#development) for native prerequisites and service startup. Never point automated tests at your everyday recording vault.

Before submitting:

```bash
bun test
bun run typecheck
bun run --cwd web lint
bun run build
bun run check:confirmations # needs Google Chrome
```

For native changes, also build the affected platform. Android changes require `bun run check:android` after building the APK. UI changes need narrow/mobile and desktop checks, keyboard navigation, both themes, and reduced-motion support. CI checks source behavior; it does not establish Bluetooth hardware compatibility.

## Tests

Write tests together with the code, not afterwards.

- Test outcomes through the real path: an API request, an import, a file on disk. Replace only what a test cannot use, such as a provider's server or the recorder.
- Cover what can go wrong as well as the normal case: lost connections, damaged or cut-off data, cancellation, repeated requests, existing user edits.
- Skip tests that repeat what the code plainly says, such as a simple condition, a constant or a list of supported models. If a broader test already covers it, do not test it again.
- Do not add parameters or exports to production code only for a test.
- Break the code on purpose and check that the test fails.
- If only real hardware can prove a change, say so in the pull request instead of adding a test that cannot.

For Bluetooth imports, use the [simulated recorder](src/sync/fixtures/simulated-recorder.ts), as in [this import test](src/api/plaud-bluetooth-import.test.ts). It needs `ffmpeg`; without it, those tests are skipped.

## Data and Protocol Boundaries

- Keep original audio and provenance. Transcript reprocessing creates versions; it must not erase a user edit.
- Reject stale revisions and preserve tombstones. Never silently overwrite another client's changes.
- Keep Bluetooth presence separate from authorization and successful transfer. Report unavailable lists as unknown/errors, not zero recordings.
- Only implement device commands backed by inspected protocol evidence and authorized hardware tests. No ownership resets, force-clear commands, firmware flashing, or guessed writes.
- Use real providers in production. Test doubles belong only in isolated automated tests; preview images must be real captures, clearly redacted where needed.
- Keep API tokens, keys, serials, signed identities, recordings, databases, APK investigation files, and proprietary SDK binaries out of commits and public logs.

## Pull Requests

Explain what changed, why, and how it was verified. Document compatibility changes and known gaps. A passing unit test is not a hardware acceptance result. Report device model/firmware without unique identifiers. Confirm third-party licensing before adding or distributing dependencies.

For vulnerabilities, follow [SECURITY.md](SECURITY.md). For other questions, [open an issue](https://github.com/neverether/OpenPlod/issues).
