# pi-thinking-stream-translate

A [pi](https://pi.dev) extension that translates the model's streamed thinking (reasoning summaries) into another language, Japanese by default.

It rewrites the `thinking_delta` and `thinking_end` events themselves, so the translation shows up everywhere pi's stream goes: the pi TUI, `pi --mode json`, and hosts that drive pi over RPC, such as T3 Code. Extensions that only draw translations in a TUI widget cannot reach those hosts.

[日本語の説明](#日本語)

## Install

```sh
pi install git:github.com/u-ichi/pi-thinking-stream-translate
```

Or copy `extensions/thinking-stream-translate.ts` into `~/.pi/agent/extensions/`.

## How it works

```mermaid
sequenceDiagram
    participant Host as Host (pi TUI / T3 Code)
    participant Ext as This extension
    participant Model as Model (e.g. gemini-4-neon)
    participant Tr as Translator model (e.g. gemini-3.5-flash-lite)
    Host->>Ext: streamSimple(model, context)
    Ext->>Model: same request through pi's built-in stream
    Model-->>Ext: thinking_delta (original language)
    Ext->>Tr: translate this delta / paragraph
    Tr-->>Ext: translation
    Ext-->>Host: thinking_delta (translated), in the original order
    Model-->>Ext: text, tool calls, done
    Ext-->>Host: passed through unchanged
```

- The extension registers a stream override (`pi.registerProvider(provider, { api, streamSimple })`) for each configured provider and calls pi's built-in stream for that API inside it.
- Translations start as soon as text arrives and run in parallel. Events are emitted in their original order, so a slow translation delays later events but never reorders them.
- `thinking_end` carries the joined translations. The final assistant message (`done`) still holds the original thinking, so the next request replays what the model actually produced.
- If a translation fails or the translator returns nothing, the original text is shown instead.
- The translation request receives only the caller's auth and transport options (`apiKey`, `headers`, `env`, `signal`, `transport`, `timeoutMs`, `maxRetries`, `maxRetryDelayMs`). Agent-loop hooks are not passed, so the translator does not run as an agent turn.

## Configuration

Set these environment variables in the environment pi starts in.

| Variable | Default | Meaning |
|---|---|---|
| `PI_THINKING_LANGUAGE` | `Japanese` | Target language, written as you would in an instruction to the model. |
| `PI_THINKING_PROVIDERS` | `google-ai-ultra:google-interactions` | Comma-separated `provider:api` pairs whose stream is translated. Other providers are not touched. |
| `PI_THINKING_MODEL` | `gemini-3.5-flash-lite` on `google-ai-ultra`, otherwise the model itself | Model id used for translation. It must belong to the same provider and API as the model being translated, because the request reuses that provider's auth. |
| `PI_THINKING_SPLIT` | `delta` for `google-interactions`, otherwise `paragraph` | `delta` translates each thinking delta as it arrives. `paragraph` buffers text and translates up to the last blank line, then the rest at the end of the thinking block. |
| `PI_THINKING_DEBUG` | unset | File to append debug lines to, such as translation failures. |

### Choosing the translator model and split mode

- Gemini on `google-interactions` sends one whole summary section (a `**Title**` line and its body) per thinking delta, so `delta` mode translates complete sections. With `gemini-3.5-flash-lite` each section takes about 2 to 5 seconds.
- Providers that stream thinking token by token need `paragraph` mode, otherwise each fragment would be translated on its own.
- A small, fast translator keeps the delay low. A larger one translates technical terms better but adds delay to every section.
- Translation requests are billed or counted against the same account as the main model.

## Tested with

- pi 1.9.0, provider `google-ai-ultra` (`google-interactions`), model `gemini-4-neon`, in the pi CLI (`--mode json`) and in T3 Code's pi provider.
- Other providers are configurable through `PI_THINKING_PROVIDERS` but have not been tested.

## Limitations

- Thinking is shown only after its translation is ready, so it appears a few seconds later than the original.
- The extension uses pi's built-in stream for the API (`getApiProvider(api)`). A provider whose own stream adds behavior on top of the API stream loses that behavior while the override is active.
- The translator sees the thinking text. Use a provider you are comfortable sending it to.

## License

MIT

---

## 日本語

pi の Gemini などが出す思考（reasoning summary）を、指定した言語（既定は日本語）に訳して表示する pi の extension です。

`thinking_delta` と `thinking_end` のイベント自体を訳文に置き換えるので、pi の TUI だけでなく、`pi --mode json` や T3 Code のように RPC で pi を動かすアプリにも訳文が出ます。

### 入れ方

```sh
pi install git:github.com/u-ichi/pi-thinking-stream-translate
```

`extensions/thinking-stream-translate.ts` を `~/.pi/agent/extensions/` に置いても動きます。

### 仕組み

- 設定した provider の stream を extension が包み、中で pi 組み込みの stream を呼びます。
- 思考の文字列が届いたらすぐ翻訳を始め、翻訳は並列に進めます。イベントは元の順番のまま流します。
- 最後に保存されるメッセージは原文のままです。次のリクエストで model に送り返す思考は変わりません。
- 翻訳に失敗したときや翻訳結果が空のときは、原文を表示します。
- 翻訳のリクエストには認証と通信の設定だけを渡し、エージェント側の hook は渡しません。翻訳役がエージェントとして答え始めるのを防ぐためです。

### 設定

pi を起動する環境で、次の環境変数を設定します。

| 環境変数 | 既定値 | 意味 |
|---|---|---|
| `PI_THINKING_LANGUAGE` | `Japanese` | 訳す先の言語 |
| `PI_THINKING_PROVIDERS` | `google-ai-ultra:google-interactions` | 翻訳する provider と API の組（`provider:api` をカンマ区切り）。ほかの provider には触りません |
| `PI_THINKING_MODEL` | `google-ai-ultra` では `gemini-3.5-flash-lite`、ほかは思考を出したモデル自身 | 翻訳に使うモデルの id。同じ provider の認証で呼ぶので、同じ provider・API のモデルを指定します |
| `PI_THINKING_SPLIT` | `google-interactions` は `delta`、ほかは `paragraph` | `delta` は届いた区切りごとに翻訳します。`paragraph` は空行までためて翻訳し、残りは思考の終わりで翻訳します |
| `PI_THINKING_DEBUG` | 未設定 | 翻訳の失敗などを書き出すファイル |

- Gemini（`google-interactions`）は思考の見出しと本文を1区切りずつ送るので、`delta` で区切りごとに訳せます。`gemini-3.5-flash-lite` なら1区切り2〜5秒です。
- 思考を1文字ずつ流す provider では `paragraph` にします。
- 軽いモデルほど表示の遅れが小さく、大きいモデルほど専門用語の訳が正確になります。
- 翻訳の呼び出しも、思考を出したモデルと同じアカウントの利用量に数えられます。

### 確認した環境

pi 1.9.0 の `google-ai-ultra`（`gemini-4-neon`）で、pi の CLI（`--mode json`）と T3 Code の pi provider で確認しました。ほかの provider は設定できますが、まだ確かめていません。
