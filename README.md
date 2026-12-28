# pi-thinking-stream-translate

[pi](https://pi.dev) のモデルが出す思考（reasoning summary）を、指定した言語（既定は日本語）に翻訳して表示する pi の extension です。

`thinking_delta` と `thinking_end` のイベント自体を訳文に置き換えます。そのため、pi の TUI だけでなく、`pi --mode json` や、T3 Code のように RPC で pi を動かすアプリにも訳文が出ます。TUI の別枠に訳文を出すだけの extension では、こうしたアプリには表示されません。

## 入れ方

```sh
pi install git:github.com/u-ichi/pi-thinking-stream-translate
```

`extensions/thinking-stream-translate.ts` を `~/.pi/agent/extensions/` に置いても動きます。

## 仕組み

```mermaid
sequenceDiagram
    participant Host as 表示するアプリ（pi の TUI・T3 Code）
    participant Ext as この extension
    participant Model as 思考を出すモデル（例 gemini-4-neon / gpt-6.3-astra）
    participant Tr as 翻訳するモデル（例 gemini-3.5-flash-lite / gpt-6-luna）
    Host->>Ext: streamSimple(model, context)
    Ext->>Model: pi 組み込みの stream で同じリクエストを送る
    Model-->>Ext: thinking_delta（原文）
    Ext->>Tr: 区切りか段落ごとに翻訳を依頼
    Tr-->>Ext: 訳文
    Ext-->>Host: thinking_delta（訳文）を元の順番で流す
    Model-->>Ext: 本文、tool の呼び出し、done
    Ext-->>Host: そのまま流す
```

- 既定では起動時に `google-ai-ultra:google-interactions`、`openai-codex:openai-codex-responses`、`anthropic:anthropic-messages` を登録します。セッション開始時に `ctx.modelRegistry.getAvailable()` で利用可能なチャットモデルを調べ、未登録の provider を追加します。
- 各 provider の stream を `pi.registerProvider(provider, { api, streamSimple })` で置き換え、その中で API ごとの pi 組み込みの stream を呼びます。
- `reasoning` を指定せずに `provider.stream()` 固有のオプション（`reasoningEffort`、`reasoningSummary`、`serviceTier`、`textVerbosity`、`thinkingLevel`、または `auto`・`none` 以外の `toolChoice`）を渡した場合は、思考を翻訳せずに組み込みの `stream` へ引数をそのまま渡します。
- 思考の文字列が届いたらすぐ翻訳を始め、翻訳は並列に進めます。イベントは元の順番のまま流すので、遅い翻訳があると後のイベントは待ちますが、順番は入れ替わりません。
- 思考を出したモデル自身が訳すとき（`PI_THINKING_MODEL` に既定値が無く、指定もしていない provider など）は、翻訳を1つずつ順に送ります。こうした provider は同時に受けられる数が少ないローカルのサーバーのことが多く、並列に送ると 429 で断られるためです。
- `thinking_end` には訳文をつないだものを入れます。最後に保存されるメッセージ（`done`）の思考は原文のままなので、次のリクエストでモデルに送り返す思考と署名は変わりません。
- 翻訳のリクエストがエラーで終わったとき（同時に受けられる数が少ないローカルのサーバーが返す 429 など）は、0.5秒後と1.5秒後に送り直します。それでも失敗したときや翻訳結果が空のときは、原文を表示します。
- 翻訳のリクエストには、呼び出し元の設定のうち認証と通信の設定（`apiKey`、`headers`、`env`、`signal`、`transport`、`timeoutMs`、`maxRetries`、`maxRetryDelayMs`）だけを渡します。エージェント側の hook（`prepareRequest`、`onPayload`、`transformContext` など）や `sessionId`・`serviceTier`・`reasoning` を渡すと、本体のセッション継続やサービスティアに影響したり、翻訳役が会話として答え始めたりするためです。Responses API（`openai-codex-responses` など）で `transport` が未指定または `auto` のときは、並列の単発翻訳で余分な WebSocket 接続を開かないよう HTTP SSE（`sse`）で送信します。
- 既定（`PI_THINKING_TRANSLATE=auto`）では、`before_agent_start` と途中介入（`steer`）の入力文と、T3 Code が Pi に渡す環境変数 `T3CODE_THREAD_ID` から、人が読む会話のターンかを判定します。次のターンでは翻訳リクエストを省き、同じ会話に人がメッセージや `steer` を送ったターンから翻訳を再開します。
  - T3 Code の定期実行タスクと、T3 Code のツールが送ったターン
  - T3 Code の子スレッド（`T3CODE_THREAD_ID` が `thread:delegated-task:` か `thread:subagent:` で始まる会話）と、`T3CODE_THREAD_ID` が無い環境で、別の会話やリンク環境のエージェントが送ったターン
  - 結果ファイルの書き出し先を末尾に指定するか、プロンプトのファイルを読むよう指示するだけの非対話バッチ実行のターン
- T3 Code のトップレベルの会話では、エージェントが `t3_thread_launch` で作った会話や別の会話から引き継いだ会話を含め、別の会話やリンク環境のエージェントが送ったターンも翻訳します。T3 Code のツールからの送信は T3 Code の外のバッチ実行にも使われるため、トップレベルの会話でも翻訳を省きます。委任した作業の完了通知で始まるターンは、直前のターンの判定を引き継ぎます。

## 設定

pi を起動する環境で、次の環境変数を設定します。

| 環境変数 | 既定値 | 意味 |
|---|---|---|
| `PI_THINKING_LANGUAGE` | `Japanese` | 訳す先の言語。モデルへの指示文にそのまま入るので、英語の言語名で書きます |
| `PI_THINKING_PROVIDERS` | 未設定または空なら利用可能な全 provider（下記の制限あり） | 対象を限定するには `provider:api` の組をカンマ区切りで指定します。指定すると自動検出を行わず、指定した組だけを登録します |
| `PI_THINKING_MODEL` | `google-ai-ultra` は `gemini-3.5-flash-lite`、`openai-codex` は `gpt-6-luna`、`anthropic` は `claude-haiku-5-5`、ほかは思考を出したモデル自身 | 翻訳に使うモデルの id。思考を出したモデルと同じ provider の認証で呼ぶので、同じ provider・API のモデルを指定します。単一のモデル id のほか、`openai-codex:gpt-6.1-terra` のような `provider:model` のカンマ区切りでも指定できます |
| `PI_THINKING_SPLIT` | `google-interactions` は `delta`、ほかは `paragraph` | `delta` は届いた `thinking_delta` ごとに翻訳します。`paragraph` は空行までためて翻訳し、残りは思考の終わりで翻訳します |
| `PI_THINKING_TRANSLATE` | `auto` | `auto` は上の「仕組み」に書いた定期実行タスク・T3 Code のツール・子スレッド・非対話バッチ実行のターンで翻訳を省き、ほかのターンを翻訳します。`1`（または `true`・`on`）で常時翻訳、`0`（または `false`・`off`）で常時無効に上書きできます |
| `PI_THINKING_SKIP_PATTERN` | 未設定 | `auto` のときに追加で翻訳を省くプロンプトの正規表現を指定します |
| `PI_THINKING_DEBUG` | 未設定 | 翻訳の失敗などを書き出すファイルのパス |

### 翻訳モデルと区切り方の選び方

- Gemini（`google-interactions`）は、思考の見出し（`**見出し**` の行）と本文を1区切りずつ `thinking_delta` で送ります。`delta` なら区切りごとに訳せます。`gemini-3.5-flash-lite` では1区切りあたり2〜5秒です。
- OpenAI Codex（`openai-codex-responses`）は思考要約を少しずつ流し、パートの区切りで空行（`\n\n`）を送るため、既定の `paragraph` でパートや段落ごとに翻訳が始まります。`gpt-6-luna`（推論オフ・標準速度・SSE）では1区切りあたり1〜2秒です。
- Claude（`anthropic`）の思考は `claude-haiku-5-5` が訳します。上記以外の provider では思考を出したモデル自身が訳します。どちらも既定の `paragraph` では空行か思考の終わりまで待ってから翻訳します。
- 軽いモデルほど表示の遅れが小さくなります。大きいモデルは専門用語を正確に訳しますが、区切りごとの遅れが大きくなります。
- 翻訳の呼び出しも、思考を出したモデルと同じアカウントの利用量に数えられます。

## 確認した環境

- pi 1.9.0 の provider `google-ai-ultra`（API は `google-interactions`、モデルは `gemini-4-neon`、翻訳モデルは `gemini-3.5-flash-lite`）および `openai-codex`（API は `openai-codex-responses`、モデルは `gpt-6.3-astra`、翻訳モデルは `gpt-6-luna`）で、pi の CLI と T3 Code の pi provider の両方で確認しました。
- pi 1.9.0 の provider `anthropic`（API は `anthropic-messages`、モデルは `claude-opus-5-5`、翻訳モデルは `claude-haiku-5-5`）と、`models.json` で定義したローカルの `openai-completions` の provider（翻訳モデルは思考を出したモデル自身）で、pi の CLI（`--mode json`）で確認しました。

## 制限

- 思考は翻訳が終わってから表示されるため、原文より数秒遅れて出ます。
- セッション開始時に検出した provider で複数の API を使う場合、`getApiProvider(api)` が組み込みの stream を返さない場合、ほかの extension が Provider オブジェクトや独自の `streamSimple` で登録した場合は追加登録しません。`PI_THINKING_DEBUG` を指定するとその理由を記録します。
- stream には API ごとの pi 組み込みの stream（`getApiProvider(api)`）を使います。API の stream の上に独自の処理を足している provider では、この extension が有効な間その処理が働きません。
- 翻訳するモデルには思考の文章が送られます。送信先を限定する場合は `PI_THINKING_PROVIDERS` に送信してよい組だけを指定してください。

## ライセンス

MIT
