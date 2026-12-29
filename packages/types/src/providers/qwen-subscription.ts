// kilocode_change - new file
import type { ModelInfo, ModelRecord } from "../model.js"

// Metadata fallback, NOT an entitlement list. Only gateway /models grants availability.
export const qwenSubscriptionDefaultModelId = "qwen3.8-max"
const known = new Set(["qwen4-max", "qwen3.8-max", "qwen3.8-flash"])

export function qwenSubscriptionModelInfo(id: string, contextWindow?: number, modalities?: string[]): ModelInfo {
	const isKnown = known.has(id)
	return {
		contextWindow: contextWindow ?? (isKnown ? 1_000_000 : 128_000),
		maxTokens: 32_000,
		supportsImages: modalities ? modalities.includes("image") : isKnown,
		supportsNativeTools: isKnown,
		defaultToolProtocol: isKnown ? "native" : "xml",
		supportsPromptCache: false,
		supportsReasoningBudget: isKnown,
		supportsReasoningEffort: isKnown ? ["disable", "low", "medium", "high"] : false,
		reasoningEffort: isKnown ? "medium" : undefined,
		inputPrice: 0,
		outputPrice: 0,
	}
}

export interface QwenSubscriptionStatus {
	connected: boolean
	phase: "idle" | "waiting" | "checking" | "ready" | "purchase" | "error"
	email?: string
	plan?: string
	device?: { url: string; userCode: string; expiresAt: number }
	models?: ModelRecord
	catalogStale?: boolean
	error?: string
}
