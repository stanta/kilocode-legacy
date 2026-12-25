// npx vitest run api/providers/__tests__/openai-codex.spec.ts

import { openAiCodexDefaultModelId, openAiCodexModels } from "@roo-code/types"

import { OpenAiCodexHandler } from "../openai-codex"

describe("OpenAiCodexHandler.getModel", () => {
	// kilocode_change start
	// Codex catalog revision 6c0cee502d215e5df2dd9a303cf2e252229c9e12, verified 2026-11-19.
	const currentModels = [
		// GPT-6.3 Astra: revision 219674a394f68f29af6b2a10225c5bd176c9b74c, verified 2026-12-14.
		{ apiModelId: "gpt-6.3-astra", contextWindow: 500_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6.2-sol", contextWindow: 1_050_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6.2-astra", contextWindow: 500_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6.1-sol", contextWindow: 1_050_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6.1-terra", contextWindow: 1_050_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6-astra", contextWindow: 1_050_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6-luna", contextWindow: 1_050_000, reasoningEffort: "medium" },
		{ apiModelId: "gpt-6-sol", contextWindow: 1_050_000, reasoningEffort: "medium" },
		// { apiModelId: "gpt-5.6-sol", contextWindow: 1_050_000, reasoningEffort: "low" },
		// { apiModelId: "gpt-5.6-terra", contextWindow: 1_050_000, reasoningEffort: "medium" },
		// { apiModelId: "gpt-5.6-luna", contextWindow: 1_050_000, reasoningEffort: "medium" },
	]
	const currentModelIds = currentModels.map(({ apiModelId }) => apiModelId)

	it.each(currentModels)(
		"should preserve supported model selection and Codex defaults: $apiModelId",
		({ apiModelId, contextWindow, reasoningEffort }) => {
			const model = new OpenAiCodexHandler({ apiModelId }).getModel()

			expect(model.id).toBe(apiModelId)
			expect(model.info.contextWindow).toBe(contextWindow)
			expect(model.info.reasoningEffort).toBe(reasoningEffort)
		},
	)

	it("should expose only the current subscription catalog", () => {
		expect(Object.keys(openAiCodexModels)).toEqual(currentModelIds)
	})

	it.each(currentModelIds)("should expose supported single-agent subscription capabilities: %s", (apiModelId) => {
		const model = new OpenAiCodexHandler({ apiModelId }).getModel()

		expect(model.info.maxTokens).toBe(128_000)
		expect(model.info.supportsImages).toBe(true)
		expect(model.info.supportsNativeTools).toBe(true)
		expect(model.info.supportsPromptCache).toBe(true)
		expect(model.info.supportsReasoningEffort).toEqual(["low", "medium", "high", "xhigh", "max"])
		expect(model.info.defaultToolProtocol).toBe("native")
		expect(model.info.includedTools).toEqual(["apply_patch"])
		expect(model.info.excludedTools).toEqual(["apply_diff", "write_to_file"])
		expect(model.info.supportsTemperature).toBe(false)
	})

	it("should select GPT-6.2 Sol by default", () => {
		expect(openAiCodexDefaultModelId).toBe("gpt-6.2-sol")
		expect(new OpenAiCodexHandler({}).getModel().id).toBe("gpt-6.2-sol")
	})

	it.each([
		"gpt-5.5",
		"gpt-5.4",
		"gpt-5.4-mini",
		"gpt-5.3-codex-spark",
		"gpt-5.3-codex",
		"gpt-5.2",
		"gpt-5.2-codex",
		"gpt-5.1-codex-max",
		"gpt-5.1-codex",
		"gpt-5.1-codex-mini",
		"gpt-5.1",
		"gpt-5-codex",
		"gpt-5-codex-mini",
		"gpt-5",
	])("should fall back when an obsolete subscription model is provided: %s", (apiModelId) => {
		const handler = new OpenAiCodexHandler({ apiModelId })

		expect(handler.getModel().id).toBe("gpt-6.2-sol")
	})

	it("should fall back to default model when an invalid model id is provided", () => {
		const handler = new OpenAiCodexHandler({ apiModelId: "not-a-real-model" })
		const model = handler.getModel()

		expect(model.id).toBe("gpt-6.2-sol")
		expect(model.info).toBeDefined()
	})
	// kilocode_change end
})
