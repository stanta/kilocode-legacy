import type { ModelInfo } from "../model.js"

/**
 * OpenAI Codex Provider
 *
 * This provider uses OAuth authentication via a ChatGPT subscription instead
 * of direct API keys. Requests are routed to the Codex backend at
 * https://chatgpt.com/backend-api/codex/responses
 *
 * Key differences from openai-native:
 * - Uses OAuth Bearer tokens instead of API keys
 * - Subscription-based pricing (no per-token costs)
 * - Limited model subset available
 * - Custom routing to Codex backend
 */

export type OpenAiCodexModelId = keyof typeof openAiCodexModels

// GPT-6.2 Sol is OpenAI's recommended default for everyday Codex work. // kilocode_change
export const openAiCodexDefaultModelId: OpenAiCodexModelId = "gpt-6.2-sol"

/**
 * Models currently available through ChatGPT sign-in for Codex.
 *
 * Sources: https://learn.chatgpt.com/docs/models and https://learn.chatgpt.com/docs/pricing.
 * Codex defaults verified on 2026-11-19 against the official client catalog:
 * https://github.com/openai/codex/blob/6c0cee502d215e5df2dd9a303cf2e252229c9e12/codex-rs/models-manager/models.json
 * Use Codex context defaults, not the larger API or opt-in context limits.
 * Keep supported older models; recommendation changes do not imply retirement.
 * Ultra requires subagent orchestration and is not exposed as a single-agent effort.
 * Zero monetary prices here do not imply unlimited usage: plan limits and credits apply.
 */
export const openAiCodexModels = {
	// kilocode_change start
	// GPT-6.3 Astra verified on 2026-12-14; availability is subject to account rollout.
	// https://github.com/openai/codex/blob/219674a394f68f29af6b2a10225c5bd176c9b74c/codex-rs/models-manager/models.json
	// Only the existing text/image, single-agent path is enabled (not audio, Ultra, or Persistent).
	"gpt-6.3-astra": {
		maxTokens: 128_000,
		contextWindow: 272_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6.3 Astra: Flagship reasoning model for complex coding, visual design, and research",
	},
	"gpt-6.2-sol": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6.2 Sol: Fast, go-to model for coding and everyday work",
	},
	"gpt-6.2-astra": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6.2 Astra: Most capable model for complex coding and professional work",
	},
	"gpt-6.1-sol": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6.1 Sol: Previous-generation model for coding and everyday work",
	},
	"gpt-6.1-terra": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6.1 Terra: Fast, efficient visual reasoning, computer use, and clear writing",
	},
	"gpt-6-astra": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6 Astra: Previous-generation model for complex coding and professional work",
	},
	"gpt-6-luna": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "medium",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6 Luna: Efficient model for focused, high-volume coding tasks",
	},
	"gpt-6-sol": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsComputerUse: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "medium",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-6 Sol: Legacy model for coding and everyday work",
	},
	"gpt-5.6-sol": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "low",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-5.6 Sol: Legacy model for coding and everyday work",
	},
	"gpt-5.6-terra": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "medium",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-5.6 Terra: Legacy balanced model for agentic coding",
	},
	"gpt-5.6-luna": {
		maxTokens: 128_000,
		contextWindow: 1_050_000,
		supportsNativeTools: true,
		defaultToolProtocol: "native",
		includedTools: ["apply_patch"],
		excludedTools: ["apply_diff", "write_to_file"],
		supportsImages: true,
		supportsPromptCache: true,
		supportsReasoningEffort: ["low", "medium", "high", "xhigh", "max"],
		reasoningEffort: "medium",
		supportsVerbosity: true,
		inputPrice: 0,
		outputPrice: 0,
		supportsTemperature: false,
		description: "GPT-5.6 Luna: Legacy fast model for simpler tasks",
	},
	// kilocode_change end
} as const satisfies Record<string, ModelInfo>
