import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Provide an in-memory stub for @earendil-works/pi-ai and @earendil-works/pi-coding-agent so
// `node --test` runs standalone without external network or peer-dependency installation.
const mockState = {
	mainCalls: 0,
	translatorCalls: 0,
	translatedText: "翻訳済みの思考",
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
	if (api !== "google-interactions") return undefined;
	return {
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
};

const mod = await import("../extensions/thinking-stream-translate.ts");
const registerExtension = mod.default;
const { classifyUserPrompt, isAutomatedPrompt, resolveTranslateMode } = mod;

function setupExtensionHarness() {
	const handlers = new Map<string, ((event: Record<string, unknown>) => void)[]>();
	const providers = new Map<string, { api: string; streamSimple: (...args: unknown[]) => AsyncIterable<Record<string, unknown>> }>();
	const pi = {
		on(event: string, handler: (ev: Record<string, unknown>) => void) {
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
		for (const fn of handlers.get(name) ?? []) fn(event);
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
