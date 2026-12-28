import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { beforeEach } from "node:test";

beforeEach(() => {
	delete process.env.T3CODE_THREAD_ID;
});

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
	translatorRequests: [] as CodexCall[],
	translatorErrors: 0,
	mainThinking: ["Plan"],
	translatorInFlight: 0,
	translatorMaxInFlight: 0,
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
	if (api === "anthropic-messages" || api === "openai-completions") {
		return {
			streamSimple(model: CodexCall["model"], context: CodexCall["context"], options: CodexCall["options"]) {
				if (context.messages.length === 0) {
					return makeMockStream([
						...mockState.mainThinking.map((delta) => ({ type: "thinking_delta", contentIndex: 0, delta, partial: {} })),
						{ type: "thinking_end", contentIndex: 0, content: mockState.mainThinking.join(""), partial: {} },
					]);
				}
				mockState.translatorRequests.push({ model, context, options });
				if (mockState.translatorErrors > 0) {
					mockState.translatorErrors--;
					return makeMockStream([], { stopReason: "error", errorMessage: "429 capacity_exhausted", content: [] });
				}
				mockState.translatorInFlight++;
				mockState.translatorMaxInFlight = Math.max(mockState.translatorMaxInFlight, mockState.translatorInFlight);
				return {
					async *[Symbol.asyncIterator]() {},
					async result() {
						await new Promise((resolve) => setTimeout(resolve, 10));
						mockState.translatorInFlight--;
						return { stopReason: "stop", content: [{ type: "text", text: mockState.translatedText }] };
					},
				};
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
			assert.ok(!providers.has(name), `registered twice: ${name}`);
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

const claude = { provider: "anthropic", api: "anthropic-messages", id: "claude-opus-5-5" };
const localModel = { provider: "local-llm", api: "openai-completions", id: "local-model" };

function registry(models: unknown[], registered: { native?: Record<string, unknown>; configs?: Record<string, unknown> } = {}) {
	return {
		getAvailable: () => models,
		getRegisteredNativeProvider: (provider: string) => registered.native?.[provider],
		getRegisteredProviderConfig: (provider: string) => registered.configs?.[provider],
	};
}

test("registers Google, Codex and Anthropic by default", () => {
	delete process.env.PI_THINKING_PROVIDERS;
	const { providers } = setupExtensionHarness();
	assert.equal(providers.size, 3);
	assert.equal(providers.get("google-ai-ultra")?.api, "google-interactions");
	assert.equal(providers.get("openai-codex")?.api, "openai-codex-responses");
	assert.equal(providers.get("anthropic")?.api, "anthropic-messages");
});

test("session_start adds only supported single-API providers once", () => {
	process.env.PI_THINKING_PROVIDERS = "";
	const { emit, providers } = setupExtensionHarness({
		modelRegistry: registry([
			claude, localModel,
			{ ...claude, provider: "mixed" },
			{ ...localModel, provider: "mixed" },
			{ provider: "unsupported", api: "unknown" },
		]),
	});
	emit("session_start");
	assert.equal(providers.get(localModel.provider)?.api, localModel.api);
	assert.equal(providers.size, 4);
	emit("session_start");
	assert.equal(providers.size, 4);
});

test("session_start leaves a native provider registered by another extension", () => {
	delete process.env.PI_THINKING_PROVIDERS;
	const native = { ...localModel, provider: "native-llm" };
	const { emit, providers } = setupExtensionHarness({
		modelRegistry: registry([native, localModel], { native: { "native-llm": { id: "native-llm" } } }),
	});
	emit("session_start");
	assert.equal(providers.has("native-llm"), false);
	assert.equal(providers.get(localModel.provider)?.api, localModel.api);
});

test("session_start leaves another extension's streamSimple in place", () => {
	delete process.env.PI_THINKING_PROVIDERS;
	const proxy = { ...localModel, provider: "proxy" };
	const { emit, providers } = setupExtensionHarness({
		modelRegistry: registry([proxy], { configs: { proxy: { api: proxy.api, streamSimple: () => "other extension" } } }),
	});
	emit("session_start");
	assert.equal(providers.has("proxy"), false);
});

test("session_start after /reload replaces this extension's earlier stream", () => {
	delete process.env.PI_THINKING_PROVIDERS;
	const first = setupExtensionHarness({ modelRegistry: registry([localModel]) });
	first.emit("session_start");
	const earlier = first.providers.get(localModel.provider)!.streamSimple;
	const reloaded = setupExtensionHarness({
		modelRegistry: registry([localModel], { configs: { [localModel.provider]: { api: localModel.api, streamSimple: earlier } } }),
	});
	reloaded.emit("session_start");
	const current = reloaded.providers.get(localModel.provider)?.streamSimple;
	assert.ok(current);
	assert.notEqual(current, earlier);
});

test("explicit PI_THINKING_PROVIDERS disables discovery", (t) => {
	process.env.PI_THINKING_PROVIDERS = "anthropic:anthropic-messages";
	t.after(() => { delete process.env.PI_THINKING_PROVIDERS; });
	const { emit, providers } = setupExtensionHarness({ modelRegistry: registry([localModel]) });
	emit("session_start");
	assert.deepEqual([...providers.keys()], ["anthropic"]);
});

test("translates Claude with Haiku and a local model with itself without session hooks", async () => {
	delete process.env.PI_THINKING_PROVIDERS;
	delete process.env.PI_THINKING_MODEL;
	delete process.env.PI_THINKING_TRANSLATE;
	const { emit, providers } = setupExtensionHarness({ modelRegistry: registry([claude, localModel]) });
	emit("session_start");
	for (const [model, expected] of [[claude, "claude-haiku-5-5"], [localModel, "local-model"]] as const) {
		mockState.translatorRequests = [];
		const stream = providers.get(model.provider)!.streamSimple(model, { messages: [] }, {
			sessionId: "main", prepareRequest() {}, onPayload() {}, transformContext() {},
		});
		const events = await Array.fromAsync(stream);
		assert.equal(events[0].delta, mockState.translatedText);
		assert.equal(events[1].content, mockState.translatedText);
		assert.equal(mockState.translatorRequests.length, 1);
		const [request] = mockState.translatorRequests;
		assert.equal(request.model.id, expected);
		assert.deepEqual(request.options, {});
	}
});

test("retries a translation that fails with a capacity error", async () => {
	delete process.env.PI_THINKING_PROVIDERS;
	delete process.env.PI_THINKING_MODEL;
	delete process.env.PI_THINKING_TRANSLATE;
	const { emit, providers } = setupExtensionHarness({ modelRegistry: registry([localModel]) });
	emit("session_start");
	mockState.translatorRequests = [];
	mockState.translatorErrors = 1;
	const events = await Array.fromAsync(providers.get(localModel.provider)!.streamSimple(localModel, { messages: [] }, {}));
	assert.equal(events[0].delta, mockState.translatedText);
	assert.equal(mockState.translatorRequests.length, 2);
});

test("stops retrying and skips queued translations after the turn is aborted", async (t) => {
	delete process.env.PI_THINKING_PROVIDERS;
	delete process.env.PI_THINKING_MODEL;
	delete process.env.PI_THINKING_TRANSLATE;
	t.after(() => { mockState.mainThinking = ["Plan"]; mockState.translatorErrors = 0; });
	mockState.mainThinking = ["A\n\n", "B"];
	mockState.translatorRequests = [];
	mockState.translatorErrors = 1;
	const { emit, providers } = setupExtensionHarness({ modelRegistry: registry([localModel]) });
	emit("session_start");
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 50);
	const started = Date.now();
	const events = await Array.fromAsync(providers.get(localModel.provider)!.streamSimple(localModel, { messages: [] }, { signal: controller.signal }));
	assert.equal(mockState.translatorRequests.length, 1);
	assert.ok(Date.now() - started < 400);
	assert.deepEqual(events.filter((event) => event.type === "thinking_delta").map((event) => event.delta), ["A\n\n", "B"]);
});

test("translates a model's own thinking one paragraph at a time and a separate translator in parallel", async (t) => {
	delete process.env.PI_THINKING_PROVIDERS;
	delete process.env.PI_THINKING_MODEL;
	delete process.env.PI_THINKING_TRANSLATE;
	t.after(() => { mockState.mainThinking = ["Plan"]; });
	mockState.mainThinking = ["First\n\n", "Second\n\n", "Third"];
	const { emit, providers } = setupExtensionHarness({ modelRegistry: registry([claude, localModel]) });
	emit("session_start");
	for (const [model, expectedMax] of [[localModel, 1], [claude, 3]] as const) {
		mockState.translatorRequests = [];
		mockState.translatorMaxInFlight = 0;
		const events = await Array.fromAsync(providers.get(model.provider)!.streamSimple(model, { messages: [] }, {}));
		assert.equal(mockState.translatorRequests.length, 3);
		assert.equal(mockState.translatorMaxInFlight, expectedMax);
		assert.equal(events.filter((event) => event.type === "thinking_delta").length, 3);
	}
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

const agentPrompt = '[T3 Code: the agent in T3 thread "132adafc-eb47-488f-92ab-d51200f4b31d" sent this message, not the user.]\n\nAudit diff';
const scheduledPrompt = '[T3 Code: scheduled task "nightly-audit" sent this prompt, not the user typing in this chat.]\nCheck logs';
const toolsHeader = "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\n";
const completion = 'Delegated task "Review" [completed] in child thread thread:delegated-task:abc (…9bab):\nDone';

test("classifyUserPrompt distinguishes top-level threads, child threads and missing thread IDs", () => {
	const agentSamples = [
		agentPrompt,
		'[T3 Code: the agent in T3 thread "abc" on linked environment "remote" sent this message, not the user.]\nSync',
		"[T3 Code: the agent in T3 thread thread_abc sent this message, not the user.]\nAudit diff",
		"[T3 Code: an agent in a linked environment sent this message, not from the user.]\nSync",
	];
	const automatedSamples = [
		scheduledPrompt,
		"[T3 Code: scheduled task nightly-audit sent this prompt, not the user.]\nCheck logs",
		toolsHeader + "Run checks",
		toolsHeader + "Read and follow the full prompt in this file:\n/tmp/runs/20261214/t3-full-prompt\n",
		agentPrompt.replace("Audit diff", "Read and follow the full prompt in this file:\n/tmp/runs/20261214/codex-prompt\n"),
		agentPrompt.replace("Audit diff", "Implement feature.\nWrite JSON matching /tmp/schemas/impl.json to this absolute path:\n/tmp/runs/20261214/result.json\n"),
		"Review the diff from main to HEAD.\nWrite the full result to this absolute path:\n/tmp/runs/20261214/review.md\n",
		"Implement feature.\nWrite JSON matching /tmp/schemas/impl.json to this absolute path:\n/tmp/runs/20261214/result.json\n",
		"Read and follow the full prompt in /tmp/runs/20261214/orca-prompt\n",
		"Read and follow the full prompt in this file:\n/tmp/runs/20261214/t3-full-prompt\n",
		"Read and follow the full prompt in this file:\n/tmp/runs/20261214/continue-prompt\n",
	];
	const wakeups = [
		completion,
		"Delegated task [failed] in child thread thread:delegated-task:abc (…1234):\nFailed",
		"Delegated task [cancelled] (…1234). Use task_status with taskId abc to read the result.",
		'Delegated task "Audit" [interrupted] (…1234):\nStopped',
		"Delegated task abc reached a terminal state. Use task_status with taskId abc to read the result.",
		"Delegated task node:delegated-task:abc (Audit) [completed]:\nAll good",
	];
	for (const [threadId, expected] of [
		["mcp:launch:abc", "translate"],
		["132adafc-eb47-488f-92ab-d51200f4b31d", "translate"],
		["thread:delegated-task:abc", "skip"],
		["thread:subagent:abc", "skip"],
		["", "skip"],
		[undefined, "skip"],
	] as const) {
		for (const sample of agentSamples) {
			assert.equal(isAutomatedPrompt(sample, "", threadId), expected === "skip", `${threadId}: ${sample}`);
			assert.equal(classifyUserPrompt(sample, "", threadId), expected, `${threadId}: ${sample}`);
		}
		for (const sample of automatedSamples) {
			assert.equal(isAutomatedPrompt(sample, "", threadId), true, sample);
			assert.equal(classifyUserPrompt(sample, "", threadId), "skip", sample);
		}
		for (const sample of wakeups) {
			assert.equal(classifyUserPrompt(sample, "", threadId), "keep", sample);
		}
		assert.equal(classifyUserPrompt("Custom batch header\nDo work", "^Custom batch header", threadId), "skip");
	}

	assert.equal(classifyUserPrompt("このスレッドの対応を進めて"), "translate");
	assert.equal(classifyUserPrompt(""), "translate"); // image-only prompt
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

test("top-level threads translate agent messages but skip scheduled tasks and T3 Code tools", async () => {
	process.env.T3CODE_THREAD_ID = "mcp:launch:abc";
	delete process.env.PI_THINKING_TRANSLATE;
	const { emit, collectDeltas } = setupExtensionHarness();
	mockState.translatorCalls = 0;
	emit("before_agent_start", { messageType: "user", prompt: agentPrompt });
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 1);

	emit("before_agent_start", { messageType: "user", prompt: scheduledPrompt });
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 1);

	process.env.T3CODE_THREAD_ID = "mcp:11111111-2222-3333-4444-555555555555";
	emit("before_agent_start", {
		messageType: "user",
		prompt: toolsHeader + "Read and follow the full prompt in this file:\n/tmp/runs/20261214/t3-full-prompt\n",
	});
	await collectDeltas();
	assert.equal(mockState.translatorCalls, 1);
});

test("child threads skip agent messages and keep skipping after a completion", async () => {
	process.env.T3CODE_THREAD_ID = "thread:delegated-task:abc";
	delete process.env.PI_THINKING_TRANSLATE;
	const { emit, collectDeltas } = setupExtensionHarness();
	mockState.mainCalls = 0;
	mockState.translatorCalls = 0;
	emit("before_agent_start", { messageType: "user", prompt: agentPrompt });
	await collectDeltas();
	assert.equal(mockState.mainCalls, 1);
	assert.equal(mockState.translatorCalls, 0);

	emit("before_agent_start", { messageType: "user", prompt: completion });
	await collectDeltas();
	assert.equal(mockState.mainCalls, 2);
	assert.equal(mockState.translatorCalls, 0);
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
