// kilocode_change - new file
import type { Anthropic } from "@anthropic-ai/sdk"
import { qwenSubscriptionModelInfo } from "@roo-code/types"
import { QwenSubscriptionHandler } from "../qwen-subscription"
import { qwenSubscriptionOAuthManager } from "../../../integrations/qwen-subscription/oauth"
import { getQwenSubscriptionModels } from "../../../integrations/qwen-subscription/models"
import { NativeToolCallParser } from "../../../core/assistant-message/NativeToolCallParser"

vi.mock("../../../integrations/qwen-subscription/oauth", () => ({
	qwenSubscriptionOAuthManager: { assertCurrent: vi.fn(), getAccess: vi.fn() },
}))
vi.mock("../../../integrations/qwen-subscription/models", () => ({
	getCachedQwenSubscriptionModels: vi.fn(() => ({})),
	getQwenSubscriptionModels: vi.fn(),
}))
vi.mock("../utils/timeout-config", () => ({ getApiRequestTimeout: () => 50 }))

const access = { token: "token-one", revision: "revision-one" }
const model = "qwen3.8-max"
const info = qwenSubscriptionModelInfo(model, undefined, ["text", "image"])
const sse = (...events: unknown[]) =>
	new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", {
		headers: { "content-type": "text/event-stream" },
	})
const end = { choices: [{ delta: {}, finish_reason: "stop" }] }
const consume = async (
	handler: QwenSubscriptionHandler,
	messages: Anthropic.Messages.MessageParam[] = [{ role: "user", content: "hi" }],
) => {
	const result = []
	for await (const chunk of handler.createMessage("system", messages)) result.push(chunk)
	return result
}

describe("Qwen subscription generation via OpenAI SDK", () => {
	let fetchMock: ReturnType<typeof vi.fn>
	beforeEach(() => {
		vi.mocked(getQwenSubscriptionModels).mockResolvedValue({ access, models: { [model]: info } })
		vi.mocked(qwenSubscriptionOAuthManager.assertCurrent).mockResolvedValue(undefined)
		vi.mocked(qwenSubscriptionOAuthManager.getAccess).mockResolvedValue(access)
		fetchMock = vi.fn().mockResolvedValue(sse(end))
		vi.stubGlobal("fetch", fetchMock)
		NativeToolCallParser.clearRawChunkState()
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		vi.clearAllMocks()
		NativeToolCallParser.clearRawChunkState()
	})
	const requestBody = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body as string)

	it.each([
		[{ reasoningEffort: "low" as const }, { enable_thinking: true, thinking_budget: 4096 }],
		[{}, { enable_thinking: true, thinking_budget: 16384 }],
		[{ reasoningEffort: "max" as const }, { enable_thinking: true, thinking_budget: 32768 }],
		[
			{ enableReasoningEffort: true, modelMaxThinkingTokens: 1234 },
			{ enable_thinking: true, thinking_budget: 1234 },
		],
		[{ enableReasoningEffort: false }, { enable_thinking: false, reasoning_effort: "none" }],
	])("serializes thinking settings %j", async (options, expected) => {
		await consume(new QwenSubscriptionHandler({ apiModelId: model, ...options }))
		expect(requestBody()).toMatchObject(expected)
		if (!("reasoning_effort" in expected)) expect(requestBody()).not.toHaveProperty("reasoning_effort")
		if (!("thinking_budget" in expected)) expect(requestBody()).not.toHaveProperty("thinking_budget")
	})

	it("uses the fixed URL, bearer, redirect policy and parses real SSE reasoning, tools and usage", async () => {
		fetchMock.mockResolvedValue(
			sse(
				{
					choices: [
						{
							delta: {
								reasoning_content: "thought",
								content: "answer",
								tool_calls: [
									{ index: 0, id: "call-a", function: { name: "read_file", arguments: '{"path":' } },
									{ index: 1, id: "call-b", function: { name: "other", arguments: '{"n":' } },
								],
							},
						},
					],
				},
				{
					choices: [
						{
							delta: {
								tool_calls: [
									{ index: 0, function: { arguments: '"a"}' } },
									{ index: 1, function: { arguments: "2}" } },
								],
							},
							finish_reason: "tool_calls",
						},
					],
				},
				{ choices: [], usage: { prompt_tokens: 10, completion_tokens: 20 } },
			),
		)
		const iterator = new QwenSubscriptionHandler({ apiModelId: model }).createMessage(
			"system",
			[{ role: "user", content: "hi" }],
			{
				taskId: "task",
				tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
				parallelToolCalls: true,
			},
		)
		const chunks = []
		for await (const chunk of iterator) {
			chunks.push(chunk)
			if (chunk.type === "tool_call_partial") NativeToolCallParser.processRawChunk(chunk)
		}
		expect(fetchMock.mock.calls[0][0]).toBe("https://api.qwen.ai/compatible-mode/v1/chat/completions")
		const init = fetchMock.mock.calls[0][1] as RequestInit
		expect(new Headers(init.headers).get("authorization")).toBe("Bearer token-one")
		expect(init.redirect).toBe("error")
		expect(requestBody()).toMatchObject({ model, stream: true, parallel_tool_calls: true })
		expect(chunks).toContainEqual({ type: "reasoning", text: "thought" })
		expect(chunks).toContainEqual({ type: "usage", inputTokens: 10, outputTokens: 20, totalCost: 0 })
		expect(chunks).toContainEqual({ type: "tool_call_end", id: "call-a" })
		expect(chunks).toContainEqual({ type: "tool_call_end", id: "call-b" })
		expect(chunks.filter((chunk) => chunk.type === "tool_call_partial")).toHaveLength(4)
	})

	it("preserves native tool IDs and arguments on continuation", async () => {
		await consume(new QwenSubscriptionHandler({ apiModelId: model }), [
			{
				role: "assistant",
				content: [{ type: "tool_use", id: "call-a", name: "read_file", input: { path: "a" } }],
			},
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "call-a", content: "result" }] },
		])
		expect(requestBody().messages).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					role: "assistant",
					tool_calls: [
						expect.objectContaining({
							id: "call-a",
							function: { name: "read_file", arguments: '{"path":"a"}' },
						}),
					],
				}),
				{ role: "tool", tool_call_id: "call-a", content: "result" },
			]),
		)
	})

	it("uses the same stream for completePrompt and rejects unentitled models", async () => {
		fetchMock.mockResolvedValue(sse({ choices: [{ delta: { content: "hello" } }] }, end))
		expect(await new QwenSubscriptionHandler({ apiModelId: model }).completePrompt("prompt")).toBe("hello")
		await expect(
			consume(new QwenSubscriptionHandler({ apiModelId: "other", openAiApiKey: "paid-key" })),
		).rejects.toThrow("not available")
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("refreshes only once on 401 and never retries other HTTP errors", async () => {
		vi.mocked(qwenSubscriptionOAuthManager.getAccess)
			.mockResolvedValueOnce(access)
			.mockResolvedValueOnce({ ...access, token: "token-two" })
			.mockResolvedValueOnce({ ...access, token: "token-two" })
		fetchMock
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ error: { message: "expired" } }), {
					status: 401,
					headers: { "content-type": "application/json" },
				}),
			)
			.mockResolvedValueOnce(sse(end))
		await consume(new QwenSubscriptionHandler({ apiModelId: model }))
		expect(fetchMock).toHaveBeenCalledTimes(2)
		expect(new Headers(fetchMock.mock.calls[1][1].headers).get("authorization")).toBe("Bearer token-two")
		expect(qwenSubscriptionOAuthManager.getAccess).toHaveBeenCalledWith(access)
		fetchMock.mockClear().mockResolvedValue(
			new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), {
				status: 429,
				headers: { "content-type": "application/json", "retry-after": "3" },
			}),
		)
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toMatchObject({
			status: 429,
			retryAfterMs: 3000,
		})
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("does not retry after an account switch or interrupted output", async () => {
		fetchMock.mockResolvedValueOnce(
			new Response("{}", { status: 401, headers: { "content-type": "application/json" } }),
		)
		vi.mocked(qwenSubscriptionOAuthManager.getAccess)
			.mockResolvedValueOnce(access)
			.mockRejectedValueOnce(new Error("session changed"))
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toThrow("session changed")
		expect(fetchMock).toHaveBeenCalledTimes(1)
		fetchMock.mockClear().mockResolvedValue(
			new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n', {
				headers: { "content-type": "text/event-stream" },
			}),
		)
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toThrow(
			"ended before completion",
		)
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("stops after the second 401 and never retries a 5xx", async () => {
		fetchMock.mockResolvedValue(
			new Response(JSON.stringify({ error: { code: "unauthorized" } }), {
				status: 401,
				headers: { "content-type": "application/json" },
			}),
		)
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toMatchObject({ status: 401 })
		expect(fetchMock).toHaveBeenCalledTimes(2)
		fetchMock.mockClear().mockImplementation(
			async () =>
				new Response(JSON.stringify({ error: { message: "Service unavailable" } }), {
					status: 503,
					headers: { "content-type": "application/json", "x-request-id": "req-503" },
				}),
		)
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toMatchObject({
			status: 503,
			message: expect.stringContaining("req-503"),
		})
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("omits unsupported tools and thinking extensions for unknown catalog models", async () => {
		vi.mocked(getQwenSubscriptionModels).mockResolvedValue({
			access,
			models: { future: qwenSubscriptionModelInfo("future") },
		})
		await consume(new QwenSubscriptionHandler({ apiModelId: "future", reasoningEffort: "high" }))
		expect(requestBody()).not.toHaveProperty("enable_thinking")
		expect(requestBody()).not.toHaveProperty("thinking_budget")
		expect(requestBody()).not.toHaveProperty("tools")
	})

	it("rejects malformed SSE without exposing its contents", async () => {
		fetchMock.mockResolvedValue(
			new Response("data: secret-token {\n\n", { headers: { "content-type": "text/event-stream" } }),
		)
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toThrow(
			"invalid generation response",
		)
	})

	it("checks supported images before transport", async () => {
		vi.mocked(getQwenSubscriptionModels).mockResolvedValue({
			access,
			models: { [model]: { ...info, supportsImages: false } },
		})
		await expect(
			consume(new QwenSubscriptionHandler({ apiModelId: model }), [
				{
					role: "user",
					content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } }],
				},
			]),
		).rejects.toThrow("does not support images")
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it("forwards supported user and tool-result images", async () => {
		const image = {
			type: "image" as const,
			source: { type: "base64" as const, media_type: "image/png" as const, data: "AA==" },
		}
		await consume(new QwenSubscriptionHandler({ apiModelId: model }), [
			{ role: "user", content: [image] },
			{ role: "assistant", content: [{ type: "tool_use", id: "call-a", name: "read_file", input: {} }] },
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "call-a", content: [image] }] },
		])
		expect(JSON.stringify(requestBody().messages).match(/data:image\/png;base64,AA==/g)).toHaveLength(2)
	})

	it("uses a newer bearer for the same catalog session and rejects an account switch", async () => {
		vi.mocked(qwenSubscriptionOAuthManager.getAccess).mockResolvedValueOnce({ ...access, token: "new-token" })
		await consume(new QwenSubscriptionHandler({ apiModelId: model }))
		expect(new Headers(fetchMock.mock.calls[0][1].headers).get("authorization")).toBe("Bearer new-token")
		vi.mocked(qwenSubscriptionOAuthManager.getAccess).mockResolvedValueOnce({
			token: "other-token",
			revision: "other",
		})
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toThrow("account changed")
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("propagates cancellation and times out requests without replay", async () => {
		const controller = new AbortController()
		controller.abort(new Error("cancelled"))
		await expect(
			new QwenSubscriptionHandler({ apiModelId: model })
				.createMessage("", [], { taskId: "task", signal: controller.signal })
				.next(),
		).rejects.toThrow("cancelled")
		expect(fetchMock).not.toHaveBeenCalled()
		fetchMock.mockImplementation(
			(_url, init: RequestInit) =>
				new Promise((_resolve, reject) =>
					init.signal?.addEventListener("abort", () =>
						reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
					),
				),
		)
		await expect(consume(new QwenSubscriptionHandler({ apiModelId: model }))).rejects.toThrow()
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("aborts an in-flight SSE body read after the first output without replaying the request", async () => {
		const abort = new AbortController()
		const reason = new DOMException("User cancelled the stream", "AbortError")
		let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined
		let transportAborted = false
		let deadline: ReturnType<typeof setTimeout> | undefined
		let waitingForNextFrame!: () => void
		const readingNextFrame = new Promise<void>((resolve) => {
			waitingForNextFrame = resolve
		})
		fetchMock.mockImplementationOnce(async (_url, init: RequestInit) => {
			const body = new ReadableStream<Uint8Array>(
				{
					start(controller) {
						bodyController = controller
						controller.enqueue(
							new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
						)
						init.signal?.addEventListener(
							"abort",
							() => {
								transportAborted = true
								controller.error(new DOMException("Response body aborted", "AbortError"))
							},
							{ once: true },
						)
					},
					pull() {
						waitingForNextFrame()
					},
				},
				{ highWaterMark: 0 },
			)
			return new Response(body, { headers: { "content-type": "text/event-stream" } })
		})
		const stream = new QwenSubscriptionHandler({ apiModelId: model }).createMessage("", [], {
			taskId: "task",
			signal: abort.signal,
		})
		const withinDeadline = new Promise<never>((_, reject) => {
			deadline = setTimeout(() => reject(new Error("SSE abort test did not settle within 2 seconds")), 2000)
		})
		try {
			expect(await Promise.race([stream.next(), withinDeadline])).toEqual({
				done: false,
				value: { type: "text", text: "partial" },
			})
			const pending = stream.next()
			const outcome = expect(Promise.race([pending, withinDeadline])).rejects.toBe(reason)
			await Promise.race([readingNextFrame, withinDeadline])
			abort.abort(reason)
			await outcome
			expect(transportAborted).toBe(true)
			await expect(stream.next()).resolves.toMatchObject({ done: true })
			expect(fetchMock).toHaveBeenCalledTimes(1)
		} finally {
			clearTimeout(deadline)
			bodyController?.error(new Error("SSE test cleanup"))
			await stream.return(undefined)
		}
	})
})
