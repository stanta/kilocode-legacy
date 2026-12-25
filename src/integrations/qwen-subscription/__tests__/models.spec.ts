// kilocode_change - new file
import { parseQwenSubscriptionModels } from "../models"

describe("Qwen subscription models", () => {
	it("only exposes models returned by the gateway and respects metadata", () => {
		const models = parseQwenSubscriptionModels({ data: [{ id: "qwen3.8-max", context_window_tokens: 64000, input_modalities: ["text"] }, { id: "future-model" }] })
		expect(Object.keys(models)).toEqual(["qwen3.8-max", "future-model"])
		expect(models["qwen3.8-max"]).toMatchObject({ contextWindow: 64000, supportsImages: false })
		expect(models["future-model"].supportsNativeTools).toBe(false)
	})
	it("rejects malformed catalog", () => {
		expect(() => parseQwenSubscriptionModels({ data: [{ id: "" }] })).toThrow()
	})
})
