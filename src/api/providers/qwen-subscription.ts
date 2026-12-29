// kilocode_change - new file
import OpenAI from "openai"
import type { Anthropic } from "@anthropic-ai/sdk"
import { qwenSubscriptionDefaultModelId, qwenSubscriptionModelInfo } from "@roo-code/types"
import type { ApiHandlerOptions } from "../../shared/api"
import { getModelMaxOutputTokens } from "../../shared/api"
import type { ApiHandlerCreateMessageMetadata, SingleCompletionHandler } from "../index"
import type { ApiStream } from "../transform/stream"
import { convertToOpenAiMessages } from "../transform/openai-format"
import { BaseProvider } from "./base-provider"
import { XmlMatcher } from "../../utils/xml-matcher"
import { NativeToolCallParser } from "../../core/assistant-message/NativeToolCallParser"
import { qwenSubscriptionOAuthManager, type QwenAccess } from "../../integrations/qwen-subscription/oauth"
import { getCachedQwenSubscriptionModels, getQwenSubscriptionModels } from "../../integrations/qwen-subscription/models"
import { qwenGatewayError } from "../../integrations/qwen-subscription/gateway-error"
import { QWEN_SUBSCRIPTION_BASE_URL } from "../../integrations/qwen-subscription/oauth-config"
import { getApiRequestTimeout } from "./utils/timeout-config"

export class QwenSubscriptionHandler extends BaseProvider implements SingleCompletionHandler {
	constructor(private readonly options: ApiHandlerOptions) {
		super()
	}

	override getModel() {
		const models = getCachedQwenSubscriptionModels()
		const id = this.options.apiModelId || Object.keys(models)[0] || qwenSubscriptionDefaultModelId
		return { id, info: Object.hasOwn(models, id) ? models[id] : qwenSubscriptionModelInfo(id) }
	}

	private async authenticatedModel() {
		const { access, models } = await getQwenSubscriptionModels()
		const id = this.options.apiModelId || Object.keys(models)[0]
		if (!id || !Object.hasOwn(models, id)) {
			throw new Error("Selected model is not available for your Qwen subscription. Choose a model in settings.")
		}
		return { access, id, info: models[id] }
	}

	private async request<T>(
		access: QwenAccess,
		send: (client: OpenAI) => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		for (let attempt = 0; ; attempt++) {
			signal?.throwIfAborted()
			await qwenSubscriptionOAuthManager.assertCurrent(access)
			const current = await qwenSubscriptionOAuthManager.getAccess()
			if (current.revision !== access.revision) throw new Error("Qwen account changed or signed out")
			access = current
			await qwenSubscriptionOAuthManager.assertCurrent(access)
			signal?.throwIfAborted()
			const client = new OpenAI({
				apiKey: access.token,
				baseURL: QWEN_SUBSCRIPTION_BASE_URL,
				maxRetries: 0,
				timeout: getApiRequestTimeout(),
				logLevel: "off",
				fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
			})
			try {
				return await send(client)
			} catch (error) {
				signal?.throwIfAborted()
				if (error instanceof OpenAI.APIError && error.status === 401 && attempt === 0) {
					access = await qwenSubscriptionOAuthManager.getAccess(access)
					continue
				}
				if (error instanceof OpenAI.APIError && error.status) {
					throw qwenGatewayError(error.status, error.error, error.headers ?? undefined)
				}
				throw error
			}
		}
	}

	private thinking(info: ReturnType<QwenSubscriptionHandler["getModel"]>["info"]) {
		if (!info.supportsReasoningBudget) return {}
		const effort = this.options.reasoningEffort
		if (this.options.enableReasoningEffort === false || effort === "disable" || effort === "none") {
			return { enable_thinking: false, reasoning_effort: "none" as const }
		}
		const budget =
			this.options.enableReasoningEffort === true && this.options.modelMaxThinkingTokens !== undefined
				? this.options.modelMaxThinkingTokens
				: effort === "low"
					? 4096
					: effort === "high" || effort === "xhigh" || effort === "max"
						? 32768
						: 16384
		return { enable_thinking: true, thinking_budget: budget }
	}

	override async *createMessage(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream {
		metadata?.signal?.throwIfAborted()
		const model = await this.authenticatedModel()
		if (
			!model.info.supportsImages &&
			messages.some(
				(message) =>
					Array.isArray(message.content) &&
					message.content.some(
						(part) =>
							part.type === "image" ||
							(part.type === "tool_result" &&
								Array.isArray(part.content) &&
								part.content.some((item) => item.type === "image")),
					),
			)
		)
			throw new Error("The selected Qwen subscription model does not support images.")
		const tools = model.info.supportsNativeTools && metadata?.toolProtocol !== "xml" ? metadata?.tools : undefined
		const converted = messages.flatMap((message) => {
			const result = convertToOpenAiMessages([message])
			if (typeof message.content !== "string") {
				const images = message.content.flatMap((part) =>
					part.type === "tool_result" && Array.isArray(part.content)
						? part.content.filter((item): item is Anthropic.ImageBlockParam => item.type === "image")
						: [],
				)
				if (images.length)
					result.push({
						role: "user",
						content: images.map((image) => {
							if (image.source.type !== "base64")
								throw new Error("Qwen tool-result images must be base64 encoded.")
							return {
								type: "image_url",
								image_url: { url: `data:${image.source.media_type};base64,${image.source.data}` },
							}
						}),
					})
			}
			return result
		})
		const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
			model: model.id,
			messages: [{ role: "system", content: systemPrompt }, ...converted],
			stream: true,
			stream_options: { include_usage: true },
			max_tokens: getModelMaxOutputTokens({
				modelId: model.id,
				model: model.info,
				settings: this.options,
				format: "openai",
			}),
			...(tools?.length
				? {
						tools,
						tool_choice: metadata?.tool_choice,
						parallel_tool_calls: metadata?.parallelToolCalls ?? false,
					}
				: {}),
		}
		// The SDK's request-options body accepts provider extensions without widening its OpenAI-only reasoning type.
		const body = { ...params, ...this.thinking(model.info) }
		const stream = await this.request(
			model.access,
			(client) => client.chat.completions.create(params, { body, signal: metadata?.signal }),
			metadata?.signal,
		)
		const matcher = new XmlMatcher(
			"think",
			(chunk) => ({ type: chunk.matched ? "reasoning" : "text", text: chunk.data }) as const,
		)
		let finished = false
		try {
			for await (const chunk of stream) {
				metadata?.signal?.throwIfAborted()
				if (!chunk || !Array.isArray(chunk.choices))
					throw new Error("Qwen returned an invalid generation response.")
				const choice = chunk.choices[0]
				const delta = choice?.delta
				if (delta?.content) yield* matcher.update(delta.content)
				const reasoning = (delta as { reasoning_content?: string } | undefined)?.reasoning_content
				if (reasoning) yield { type: "reasoning", text: reasoning }
				for (const call of delta?.tool_calls ?? []) {
					yield {
						type: "tool_call_partial",
						index: call.index,
						id: call.id,
						name: call.function?.name,
						arguments: call.function?.arguments,
					}
				}
				if (choice?.finish_reason) {
					finished = true
					yield* NativeToolCallParser.processFinishReason(choice.finish_reason)
				}
				if (chunk.usage)
					yield {
						type: "usage",
						inputTokens: chunk.usage.prompt_tokens,
						outputTokens: chunk.usage.completion_tokens,
						totalCost: 0,
					}
			}
			metadata?.signal?.throwIfAborted()
			if (!finished) throw new Error("Qwen generation stream ended before completion.")
			yield* matcher.final()
		} catch (error) {
			metadata?.signal?.throwIfAborted()
			if (error instanceof SyntaxError) throw new Error("Qwen returned an invalid generation response.")
			if (error instanceof OpenAI.APIError)
				throw qwenGatewayError(error.status ?? 500, error.error, error.headers ?? undefined)
			throw error
		} finally {
			stream.controller.abort()
		}
	}

	async completePrompt(prompt: string): Promise<string> {
		let text = ""
		for await (const chunk of this.createMessage("", [{ role: "user", content: prompt }])) {
			if (chunk.type === "text") text += chunk.text
		}
		return text
	}
}
