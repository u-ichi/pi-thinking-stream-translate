import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Provide an in-memory stub for @earendil-works/pi-ai and @earendil-works/pi-coding-agent so
// `node --test` runs standalone without external network or peer-dependency installation.
type CodexCall = {
	model: Record<string, unknown>;
	context: { messages: Array<{ content: unknown }> };
	options: Record<string, unknown>;
};

const mockState = {
	mainCalls: 0,
	translatorCalls: 0,
	translatedText: "翻訳済みの思考",
	googleRawCalls: [] as CodexCall[],
	codexRawCalls: [] as CodexCall[],
	codexMainCalls: [] as CodexCall[],
	codexTranslatorCalls: [] as CodexCall[],
};

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "@earendil-works/pi-ai") {
			return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(`
				export function createAssistantMessageEventStream() {
					const queue = [];
					let ended = false;
					let notify = null;
					return {
						push(item) {
							queue.push(item);
							if (notify) { const fn = notify; notify = null; fn(); }
						},
						end() {
							ended = true;
							if (notify) { const fn = notify; notify = null; fn(); }
						},
						async *[Symbol.asyncIterator]() {
							while (true) {
								while (queue.length > 0) yield queue.shift();
								if (ended) return;
								await new Promise((r) => { notify = r; });
							}
						},
					};
				}
				export function getApiProvider(api) {
					return globalThis.__mockGetApiProvider(api);
				}
			`) };
		}
		if (specifier === "@earendil-works/pi-coding-agent") {
			return { shortCircuit: true, url: "data:text/javascript,export {};" };
		}
		return nextResolve(specifier, context);
	},
});

function makeMockStream(events: unknown[], finalResult?: unknown) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const ev of events) yield ev;
		},
		async result() {
			return finalResult;
		},
	};
}

(globalThis as Record<string, unknown>).__mockGetApiProvider = (api: string) => {
	if (api === "google-interactions") {
		return {
			stream(model: CodexCall["model"], context: CodexCall["context"], options: CodexCall["options"]) {
				mockState.googleRawCalls.push({ model, context, options });
				return makeMockStream([{ type: "thinking_delta", contentIndex: 0, delta: "Original Google", partial: {} }]);
			},
			streamSimple(model: { id: string }) {
				if (model.id === "gemini-3.5-flash-lite") {
					mockState.translatorCalls++;
					return makeMockStream([], {
						stopReason: "stop",
						content: [{ type: "text", text: mockState.translatedText }],
					});
				}
				mockState.mainCalls++;
				return makeMockStream([
					{ type: "thinking_delta", contentIndex: 0, delta: "**Plan**\nInspect files", partial: {} },
					{ type: "thinking_end", contentIndex: 0, content: "**Plan**\nInspect files", partial: {} },
					{ type: "text_delta", contentIndex: 1, delta: "Done", partial: {} },
				]);
			},
		};
	}
	if (api === "openai-codex-responses") {
		return {
			stream(model: CodexCall["model"], context: CodexCall["context"], options: CodexCall["options"]) {
				mockState.codexRawCalls.push({ model, context, options });
				return makeMockStream([{ type: "thinking_delta", contentIndex: 0, delta: "Original", partial: {} }]);
			},
			streamSimple(
				model: Record<string, unknown>,
				trContext: { messages: Array<{ content: unknown }> },
				options: Record<string, unknown> = {},
			) {
				if (model.id === "gpt-6-luna" || model.id === "gpt-6.1-terra") {
					mockState.codexTranslatorCalls.push({ model, context: trContext, options });
					const userMsg = trContext.messages[1]?.content as Array<{ text: string }>;
					const src = userMsg?.[0]?.text ?? "";
					const translated = src.includes("Checking steer")
						? "**steer を確認中**"
						: "**テストを実行中**";
					return makeMockStream([], {
						stopReason: "stop",
						content: [{ type: "text", text: translated }],
					});
				}
				mockState.codexMainCalls.push({ model, context: trContext, options });
				return makeMockStream([
					{ type: "thinking_delta", contentIndex: 0, delta: "**Checking", partial: {} },
					{ type: "thinking_delta", contentIndex: 0, delta: " steer**", partial: {} },
					{ type: "thinking_delta", contentIndex: 0, delta: "\n\n", partial: {} },
					{ type: "thinking_delta", contentIndex: 0, delta: "**Running", partial: {} },
					{ type: "thinking_delta", contentIndex: 0, delta: " tests**", partial: {} },
					{ type: "thinking_end", contentIndex: 0, content: "**Checking steer**\n\n**Running tests**", partial: {} },
					{ type: "text_delta", contentIndex: 1, delta: "Finished", partial: {} },
				]);
			},
		};
	}
	return undefined;
};

const mod = await import("../extensions/thinking-stream-translate.ts");
const registerExtension = mod.default;
const {
	classifyUserPrompt,
	isAutomatedPrompt,
	isRawStreamOptions,
	resolveTranslateMode,
	resolveTranslatorModel,
	resolveTranslatorModelId,
} = mod;

function setupExtensionHarness(ctx?: Record<string, unknown>) {
	const handlers = new Map<string, ((event: Record<string, unknown>, handlerCtx?: Record<string, unknown>) => void)[]>();
	const providers = new Map<string, { api: string; streamSimple: (...args: unknown[]) => AsyncIterable<Record<string, unknown>> }>();
	const pi = {
		on(event: string, handler: (ev: Record<string, unknown>, handlerCtx?: Record<string, unknown>) => void) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerProvider(name: string, cfg: { api: string; streamSimple: (...args: unknown[]) => AsyncIterable<Record<string, unknown>> }) {
			providers.set(name, cfg);
		},
	};
	registerExtension(pi);
	const emit = (name: string, event: Record<string, unknown> = {}) => {
		for (const fn of handlers.get(name) ?? []) fn(event, ctx);
	};
	const collectDeltas = async () => {
		const provider = providers.get("google-ai-ultra")!;
		const stream = provider.streamSimple(
			{ id: "gemini-4-neon", provider: "google-ai-ultra", api: "google-interactions" },
			{ messages: [{ role: "user", content: "compaction summary converted to user", timestamp: 1 }] },
			{},
		);
		const events: Record<string, unknown>[] = [];
		for await (const ev of stream) events.push(ev);
		return events;
	};
	return { emit, collectDeltas, providers };
}

test("registers both google-ai-ultra and openai-codex by default", () => {
	const { providers } = setupExtensionHarness();
	assert.equal(providers.get("google-ai-ultra")?.api, "google-interactions");
	assert.equal(providers.get("openai-codex")?.api, "openai-codex-responses");
});

test("resolveTranslatorModelId and resolveTranslatorModel handle defaults, provider:model overrides, and thinkingLevelMap", () => {
	assert.equal(resolveTranslatorModelId("google-ai-ultra", "gemini-4-neon", undefined), "gemini-3.5-flash-lite");
	assert.equal(resolveTranslatorModelId("openai-codex", "gpt-6.3-astra", undefined), "gpt-6-luna");
	assert.equal(
		resolveTranslatorModelId("openai-codex", "gpt-6.3-astra", "openai-codex:gpt-6.1-terra,google-ai-ultra:gemini-3.5-flash-lite"),
		"gpt-6.1-terra",
	);
	assert.equal(
		resolveTranslatorModelId("google-ai-ultra", "gemini-4-neon", "openai-codex:gpt-6.1-terra"),
		"gemini-3.5-flash-lite",
	);
	assert.equal(resolveTranslatorModelId("openai-codex", "gpt-6.3-astra", "gpt-6.2-sol"), "gpt-6.2-sol");
	// Colon-bearing single model IDs (such as OpenRouter :free or Ollama :8b tags) stay intact.
	const openRouterProviders = new Set(["openrouter", "openai-codex", "google-ai-ultra"]);
	assert.equal(
		resolveTranslatorModelId("openrouter", "anthropic/claude-opus-4", "google/gemma-4-26b-a4b-it:free", openRouterProviders),
		"google/gemma-4-26b-a4b-it:free",
	);
	assert.equal(
		resolveTranslatorModelId(
			"openrouter",
			"anthropic/claude-opus-4",
			"openai-codex:gpt-6.1-terra,openrouter:google/gemma-4-26b-a4b-it:free",
			openRouterProviders,
		),
		"google/gemma-4-26b-a4b-it:free",
	);

	const astraModel = {
		id: "gpt-6.3-astra",
		name: "GPT-6.3 Astra",
		provider: "openai-codex",
		api: "openai-codex-responses",
		baseUrl: "https://chatgpt.com/backend-api",
		reasoning: true,
		thinkingLevelMap: { off: null, low: "low", medium: "medium" },
	};

	// Without catalog lookup, synthetic translator clears gpt-6.3-astra's `off: null` thinkingLevelMap.
	const synthetic = resolveTranslatorModel(astraModel as never, undefined, undefined);
	assert.equal(synthetic.id, "gpt-6-luna");
	assert.equal(synthetic.thinkingLevelMap, undefined);

	// With catalog lookup, uses catalog gpt-6-luna descriptor while preserving resolved runtime baseUrl.
	const catalogLuna = {
		id: "gpt-6-luna",
		name: "GPT-6 Luna",
		provider: "openai-codex",
		api: "openai-codex-responses",
		baseUrl: "https://default.invalid",
		reasoning: true,
		thinkingLevelMap: { off: "none", low: "low" },
	};
	const resolved = resolveTranslatorModel(
		{ ...astraModel, baseUrl: "https://custom.chatgpt.backend" } as never,
		(p, id) => (p === "openai-codex" && id === "gpt-6-luna" ? (catalogLuna as never) : undefined),
		undefined,
	);
	assert.equal(resolved.id, "gpt-6-luna");
	assert.equal(resolved.baseUrl, "https://custom.chatgpt.backend");
	assert.deepEqual(resolved.thinkingLevelMap, { off: "none", low: "low" });
});

test("isRawStreamOptions recognizes raw stream options only without simple reasoning", () => {
	assert.equal(isRawStreamOptions({ reasoningEffort: "medium" }), true);
	assert.equal(isRawStreamOptions({ reasoningEffort: "none" }), true);
	assert.equal(isRawStreamOptions({ reasoningEffort: undefined }), true);
	assert.equal(isRawStreamOptions({ reasoningSummary: "auto" }), true);
	assert.equal(isRawStreamOptions({ reasoningSummary: null }), true);
	assert.equal(isRawStreamOptions({ serviceTier: "priority" }), true);
	assert.equal(isRawStreamOptions({ textVerbosity: "low" }), true);
	assert.equal(isRawStreamOptions({ thinkingLevel: "HIGH" }), true);
	assert.equal(isRawStreamOptions({ toolChoice: "required" }), true);
	assert.equal(isRawStreamOptions({ toolChoice: "any" }), true);
	assert.equal(isRawStreamOptions({ toolChoice: "auto" }), false);
	assert.equal(isRawStreamOptions({ toolChoice: "none" }), false);
	assert.equal(isRawStreamOptions({ reasoning: "high", reasoningEffort: "medium" }), false);
	assert.equal(isRawStreamOptions({ reasoning: "high", serviceTier: "priority" }), false);
	assert.equal(isRawStreamOptions({}), false);
	assert.equal(isRawStreamOptions(undefined), false);
});

for (const [label, rawOptions] of [
	["reasoningEffort=medium", { reasoningEffort: "medium", onPayload: (payload: unknown) => payload }],
	["reasoningEffort=none", { reasoningEffort: "none", onPayload: (payload: unknown) => payload }],
	["reasoningEffort=undefined", { reasoningEffort: undefined, onPayload: (payload: unknown) => payload }],
	["serviceTier+toolChoice=required", { serviceTier: "priority", toolChoice: "required" }],
] as const) {
	test(`passes ${label} on openai-codex to stream even when translation is forced`, async (t) => {
		process.env.PI_THINKING_TRANSLATE = "1";
		t.after(() => { delete process.env.PI_THINKING_TRANSLATE; });
		mockState.codexRawCalls = [];
		mockState.codexMainCalls = [];
		mockState.codexTranslatorCalls = [];

		const provider = setupExtensionHarness().providers.get("openai-codex")!;
		const model = { id: "gpt-6.3-astra", provider: "openai-codex", api: "openai-codex-responses" };
		const context = { messages: [] };
		const options = Object.freeze({ ...rawOptions });
		const events = await Array.fromAsync(provider.streamSimple(model, context, options));

		assert.equal(mockState.codexRawCalls.length, 1);
		const [call] = mockState.codexRawCalls;
		assert.equal(call.model, model);
		assert.equal(call.context, context);
		assert.equal(call.options, options);
		assert.equal("maxTokens" in call.options, false);
		assert.equal(mockState.codexMainCalls.length, 0);
		assert.equal(mockState.codexTranslatorCalls.length, 0);
		assert.equal(events[0].delta, "Original");
	});
}

test("passes google-interactions thinkingLevel and toolChoice=any to stream even when translation is forced", async (t) => {
	process.env.PI_THINKING_TRANSLATE = "1";
	t.after(() => { delete process.env.PI_THINKING_TRANSLATE; });
	mockState.googleRawCalls = [];
	mockState.mainCalls = 0;
	mockState.translatorCalls = 0;

	const provider = setupExtensionHarness().providers.get("google-ai-ultra")!;
	const model = { id: "gemini-4-neon", provider: "google-ai-ultra", api: "google-interactions" };
	const context = { messages: [] };
	const options = Object.freeze({ thinkingLevel: "HIGH", toolChoice: "any" });
	const events = await Array.fromAsync(provider.streamSimple(model, context, options));

	assert.equal(mockState.googleRawCalls.length, 1);
	const [call] = mockState.googleRawCalls;
	assert.equal(call.model, model);
	assert.equal(call.context, context);
	assert.equal(call.options, options);
	assert.equal(mockState.mainCalls, 0);
	assert.equal(mockState.translatorCalls, 0);
	assert.equal(events[0].delta, "Original Google");
});

test("translates openai-codex paragraph chunks with gpt-6-luna over SSE without leaking session or tier hooks", async () => {
	delete process.env.PI_THINKING_TRANSLATE;
	delete process.env.PI_THINKING_MODEL;
	mockState.codexMainCalls = [];
	mockState.codexTranslatorCalls = [];

	const catalogLuna = {
		id: "gpt-6-luna",
		name: "GPT-6 Luna",
		provider: "openai-codex",
		api: "openai-codex-responses",
		baseUrl: "https://chatgpt.com/backend-api",
		reasoning: true,
		thinkingLevelMap: { off: "none", low: "low" },
	};
	const { emit, providers } = setupExtensionHarness({
		modelRegistry: {
			find(provider: string, id: string) {
				if (provider === "openai-codex" && id === "gpt-6-luna") return catalogLuna;
				return undefined;
			},
		},
	});

	emit("before_agent_start", { messageType: "user", prompt: "進捗を教えて" });

	const codexProvider = providers.get("openai-codex")!;
	const stream = codexProvider.streamSimple(
		{
			id: "gpt-6.3-astra",
			provider: "openai-codex",
			api: "openai-codex-responses",
			baseUrl: "https://chatgpt.com/backend-api",
			reasoning: true,
			thinkingLevelMap: { off: null, low: "low" },
		},
		{ messages: [{ role: "user", content: "進捗を教えて", timestamp: 1 }] },
		{
			apiKey: "test-token",
			transport: "auto",
			sessionId: "main-ws-session",
			serviceTier: "priority",
			reasoning: "high",
			onPayload: () => ({ service_tier: "priority" }),
		},
	);

	const events: Record<string, unknown>[] = [];
	for await (const ev of stream) events.push(ev);

	assert.equal(mockState.codexMainCalls.length, 1);
	assert.equal(mockState.codexTranslatorCalls.length, 2);
	for (const call of mockState.codexTranslatorCalls) {
		assert.equal(call.model.id, "gpt-6-luna");
		assert.deepEqual(call.model.thinkingLevelMap, { off: "none", low: "low" });
		assert.equal(call.options.transport, "sse");
		assert.equal(call.options.apiKey, "test-token");
		assert.equal("sessionId" in call.options, false);
		assert.equal("serviceTier" in call.options, false);
		assert.equal("reasoning" in call.options, false);
		assert.equal("onPayload" in call.options, false);
	}

	assert.deepEqual(
		events.map((e) => ({ type: e.type, delta: e.delta, content: e.content })),
		[
			{ type: "thinking_delta", delta: "**steer を確認中**\n\n", content: undefined },
			{ type: "thinking_delta", delta: "**テストを実行中**", content: undefined },
			{ type: "thinking_end", delta: undefined, content: "**steer を確認中**\n\n**テストを実行中**" },
			{ type: "text_delta", delta: "Finished", content: undefined },
		],
	);
});

test("classifyUserPrompt recognizes all four T3 automated provenance prefixes and batch directives", () => {
	const automatedSamples = [
		"[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\nRun checks",
		"[T3 Code: the agent in T3 thread thread_abc sent this message, not the user.]\nAudit diff",
		"[T3 Code: scheduled task nightly-audit sent this prompt, not the user.]\nCheck logs",
		"[T3 Code: an agent in a linked environment sent this message, not from the user.]\nSync",
		"Review the diff from main to HEAD.\nWrite the full result to this absolute path:\n/tmp/runs/20261214/review.md\n",
		"Implement feature.\nWrite JSON matching /tmp/schemas/impl.json to this absolute path:\n/tmp/runs/20261214/result.json\n",
		"Read and follow the full prompt in /tmp/runs/20261214/orca-prompt\n",
		"Read and follow the full prompt in this file:\n/tmp/runs/20261214/t3-full-prompt\n",
	];
	for (const sample of automatedSamples) {
		assert.equal(isAutomatedPrompt(sample), true, `expected automated: ${sample}`);
		assert.equal(classifyUserPrompt(sample), "skip", `expected skip: ${sample}`);
	}

	assert.equal(classifyUserPrompt("このスレッドの対応を進めて"), "translate");
	assert.equal(classifyUserPrompt(""), "translate"); // image-only prompt
	assert.equal(
		classifyUserPrompt("Delegated task node:delegated-task:abc (Audit) [completed]:\nAll good"),
		"keep",
	);
	assert.equal(isAutomatedPrompt("Custom batch header\nDo work", "^Custom batch header"), true);
});

test("resolveTranslateMode handles auto, on, and off values", () => {
	assert.equal(resolveTranslateMode(undefined), "auto");
	assert.equal(resolveTranslateMode("auto"), "auto");
	assert.equal(resolveTranslateMode("0"), "off");
	assert.equal(resolveTranslateMode("false"), "off");
	assert.equal(resolveTranslateMode("OFF"), "off");
	assert.equal(resolveTranslateMode("1"), "on");
	assert.equal(resolveTranslateMode("true"), "on");
	assert.equal(resolveTranslateMode("ON"), "on");
});

test("skips automated turns without double-starting stream, survives compaction, and resumes on human input or steer", async () => {
	delete process.env.PI_THINKING_TRANSLATE;
	const { emit, collectDeltas } = setupExtensionHarness();

	// 1. Automated turn: underlying stream starts once, translator is not called, compaction summary in TranscriptContext does not re-enable translation.
	mockState.mainCalls = 0;
	mockState.translatorCalls = 0;
	emit("before_agent_start", {
		messageType: "user",
		prompt: "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\nRun tests",
	});
	const autoEvents = await collectDeltas();
	assert.equal(mockState.mainCalls, 1);
	assert.equal(mockState.translatorCalls, 0);
	assert.equal(autoEvents[0].delta, "**Plan**\nInspect files");

	// Second LLM request in the same automated turn (e.g. after tool call or compactionSummary): still skipped!
	await collectDeltas();
	assert.equal(mockState.mainCalls, 2);
	assert.equal(mockState.translatorCalls, 0);

	// Subagent completion wakeup inside automated session keeps automated state ("keep" -> still false).
	emit("before_agent_start", {
		messageType: "user",
		prompt: "Delegated task node:delegated-task:123 [completed]:\nDone",
	});
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 0);

	// Queued human followUp (whether via rpc or interactive TUI) does NOT flip the currently streaming automated turn early.
	emit("input", {
		text: "次にここも見て",
		source: "rpc",
		streamingBehavior: "followUp",
	});
	emit("input", {
		text: "TUIからのfollowUp",
		source: "interactive",
		streamingBehavior: "followUp",
	});
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 0);

	// Mid-turn human steer immediately restores translation for the next request in the turn.
	emit("input", {
		text: "ちょっと待って、日本語で状況を見せて",
		source: "rpc",
		streamingBehavior: "steer",
	});
	const steeredEvents = await collectDeltas();
	assert.equal(mockState.translatorCalls, 1);
	assert.equal(steeredEvents[0].delta, "翻訳済みの思考");

	// Subagent completion wakeup inside interactive human session keeps translating ("keep" -> still true).
	emit("before_agent_start", {
		messageType: "user",
		prompt: "Delegated task node:delegated-task:456 [completed]:\nSubagent result",
	});
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 2);
});

test("PI_THINKING_TRANSLATE env overrides automatic classification", async () => {
	const { emit, collectDeltas } = setupExtensionHarness();

	process.env.PI_THINKING_TRANSLATE = "1";
	mockState.translatorCalls = 0;
	emit("before_agent_start", {
		messageType: "user",
		prompt: "[T3 Code: scheduled task check sent this prompt, not the user.]\nAudit",
	});
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 1);

	process.env.PI_THINKING_TRANSLATE = "0";
	emit("before_agent_start", {
		messageType: "user",
		prompt: "人間の質問です",
	});
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 1); // unchanged

	delete process.env.PI_THINKING_TRANSLATE;
});
