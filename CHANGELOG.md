# Changelog

## [0.2.1] - 2026-12-29

- Translate turns that an agent in another T3 Code thread or a linked environment sent to a T3 Code top-level thread, such as a thread that an agent launched or handed over. These turns are still skipped in T3 Code child threads (`T3CODE_THREAD_ID` starting with `thread:delegated-task:` or `thread:subagent:`) and when `T3CODE_THREAD_ID` is not set. Turns that T3 Code tools or scheduled tasks sent are still skipped in every thread, since T3 Code tools also carry batch runs from outside T3 Code.
- Recognize a batch prompt that points to a prompt file after a T3 Code provenance header, and prompt files whose names end in `prompt`, such as `codex-prompt` and `continue-prompt`.
- Recognize T3 Code's current delegated task completion message (`Delegated task "<title>" [<status>] in child thread ...`), so a wakeup keeps the decision of the previous turn again.

## [0.2.0] - 2026-12-29

- Register Anthropic at startup and translate its thinking with `claude-haiku-5-5` by default.
- Discover other available providers with a single supported API at session start unless `PI_THINKING_PROVIDERS` is set to a nonempty value. Providers that other extensions register as Provider objects or with their own `streamSimple` are left as they are.
- Retry a failed translation request twice before showing the original thinking.
- Translate one chunk at a time when a model translates its own thinking, so local servers with few slots do not reject requests. Stop retrying and skip queued translations once the turn is aborted.
- Tell the translator that the notes are quoted text, not a request, so it translates notes that mention an answer format instead of answering them.

## [0.1.0] - 2026-12-10

- First release: translate streamed thinking for configured providers, with `delta` and `paragraph` split modes.
