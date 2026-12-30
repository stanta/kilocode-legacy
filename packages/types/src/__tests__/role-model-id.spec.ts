// kilocode_change - new file
import { describe, expect, it } from "vitest"
import { getModelId, withModelId } from "../provider-settings.js"

describe("role model ID overrides", () => {
	for (const provider of ["openai", "openai-responses"] as const) {
		it(`uses the model field actually consumed by ${provider}`, () => {
			const result = withModelId({ apiProvider: provider, apiModelId: "stale" }, "requested")
			expect(result).toMatchObject({ ok: true, modelIdKey: "openAiModelId", settings: { openAiModelId: "requested" } })
			if (result.ok) expect(getModelId(result.settings)).toBe("requested")
		})
	}
	it("retains the independent LM Studio draft model", () => {
		const result = withModelId({ apiProvider: "lmstudio", lmStudioDraftModelId: "draft" }, "main")
		expect(result).toMatchObject({ ok: true, settings: { lmStudioModelId: "main", lmStudioDraftModelId: "draft" } })
	})
})
