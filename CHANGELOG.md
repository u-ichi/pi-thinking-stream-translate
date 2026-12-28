# Changelog

## [0.2.0] - 2026-12-29

- Register Anthropic at startup and translate its thinking with `claude-haiku-5-5` by default.
- Discover other available providers with a single supported API at session start unless `PI_THINKING_PROVIDERS` is set to a nonempty value. Providers that other extensions register as Provider objects or with their own `streamSimple` are left as they are.
- Retry a failed translation request twice before showing the original thinking.
- Translate one chunk at a time when a model translates its own thinking, so local servers with few slots do not reject requests. Stop retrying and skip queued translations once the turn is aborted.
- Tell the translator that the notes are quoted text, not a request, so it translates notes that mention an answer format instead of answering them.

## [0.1.0] - 2026-12-10

- First release: translate streamed thinking for configured providers, with `delta` and `paragraph` split modes.
