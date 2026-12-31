// kilocode_change - new file
import { describe, expect, it, vi } from "vitest"
import {
	prepareRoleSession,
	persistedRoleSession,
	hydrateRoleSession,
	selectConfirmedFreeModel,
} from "../RoleProviderSession"
import type { ProviderSettings } from "@roo-code/types"
import type { RoleDefaultsFile } from "../../../utils/kilo-config-file"

const profile = {
	name: "Work",
	id: "p1",
	apiProvider: "openrouter" as const,
	openRouterApiKey: "secret",
	openRouterModelId: "old",
	modelTemperature: 1,
}
const profiles = {
	listConfig: async () => [{ id: "p1", name: "Work", apiProvider: "openrouter" as const }],
	resolveProfile: async () => profile,
	getModeConfigId: async () => undefined,
}
const missing: RoleDefaultsFile = { status: "missing" }
const file = (block: unknown): RoleDefaultsFile => ({ status: "valid", block, path: "config.json" })
const settings: ProviderSettings = { apiProvider: "openrouter", openRouterModelId: "old" }
const base = { name: "Work", settings }
const common = {
	context: "dialogs" as const,
	mode: "code",
	customModes: [],
	profiles,
	base,
	allowed: () => true,
	warn: vi.fn(),
}

describe("role session snapshot", () => {
	it("prepares unvisited roles and preserves model configuration across history restoration", async () => {
		const config = await prepareRoleSession({
			...common,
			files: {
				global: missing,
				project: file({
					dialogs: {
						roles: {
							code: {
								provider: "openrouter",
								model: "code-model",
								model_config: { modelTemperature: 0 },
							},
							architect: { provider: "openrouter", model: "architect-model" },
						},
					},
				}),
			},
			freeModel: async () => undefined,
		})
		expect(config?.modeBindings?.architect.modelId).toBe("architect-model")
		expect(config?.modeBindings?.code.apiConfiguration.modelTemperature).toBe(0)
		if (!config) throw new Error("Expected session")
		const saved = persistedRoleSession(config)
		expect(JSON.stringify(saved)).not.toContain("secret")
		expect(saved.modeBindings?.code.profileId).toBe("p1")
		const restored = await hydrateRoleSession(saved, {
			...profiles,
			resolveProfile: async () => ({
				...profile,
				openRouterModelId: "changed",
				modelTemperature: 2,
				openRouterApiKey: "rotated",
			}),
		})
		expect(restored.modeBindings?.code.apiConfiguration).toMatchObject({
			openRouterModelId: "code-model",
			modelTemperature: 0,
			openRouterApiKey: "rotated",
		})
		expect(restored.modeBindings?.architect.modelId).toBe("architect-model")
	})

	it("blocks a role if no confirmed free model exists", async () => {
		const config = await prepareRoleSession({
			...common,
			files: {
				global: missing,
				project: file({
					dialogs: { roles: { code: { provider: "openrouter", model: "x", provideer_profile: "absent" } } },
				}),
			},
			freeModel: async () => undefined,
		})
		expect(config?.currentMode).toBe("code")
		expect(config?.modeBindings?.code).toMatchObject({ blocked: true, provider: "kilocode" })
		expect(config?.modeBindings?.code.modelId).toBeUndefined()
	})

	it("uses an explicitly confirmed free model for a bad assignment", async () => {
		const config = await prepareRoleSession({
			...common,
			files: { global: missing, project: file({ dialogs: { roles: { code: null } } }) },
			freeModel: async () => "confirmed-free",
		})
		expect(config?.modeBindings?.code).toMatchObject({
			blocked: false,
			provider: "kilocode",
			modelId: "confirmed-free",
		})
	})

	it("keeps the selected role model and parameters independent of subsequent file edits", async () => {
		const roles = {
			code: { provider: "openrouter", model: "original" },
			architect: { provider: "openrouter", model: "architect" },
		}
		const files = { global: missing, project: file({ dialogs: { roles } }) }
		const old = await prepareRoleSession({ ...common, files, freeModel: async () => undefined })
		roles.architect.model = "new-model"
		const next = await prepareRoleSession({ ...common, files, freeModel: async () => undefined })
		expect(old?.modeBindings?.architect.modelId).toBe("architect")
		expect(next?.modeBindings?.architect.modelId).toBe("new-model")
	})

	it("keeps private URL parameters out of persisted snapshots", async () => {
		const config = await prepareRoleSession({
			...common,
			profiles: {
				...profiles,
				resolveProfile: async () => ({
					...profile,
					openRouterBaseUrl: "https://example.test?token=private-value",
				}),
			},
			files: {
				global: missing,
				project: file({ dialogs: { roles: { code: { provider: "openrouter", model: "model" } } } }),
			},
			freeModel: async () => undefined,
		})
		if (!config) throw new Error("Missing session")
		const saved = persistedRoleSession(config)
		expect(JSON.stringify(saved)).not.toContain("private-value")
		expect(saved.modeBindings?.code.blocked).toBe(true)
	})

	it("keeps the existing path when no role defaults are present", async () => {
		expect(
			await prepareRoleSession({
				...common,
				files: { global: missing, project: missing },
				freeModel: async () => undefined,
			}),
		).toBeUndefined()
	})
	it("uses a confirmed free catalog model when defaultFreeModel is absent", async () => {
		const config = await prepareRoleSession({
			...common,
			files: { global: missing, project: file({ dialogs: { roles: { code: null } } }) },
			freeModel: async () => undefined,
			freeCatalog: async () => "catalog-free",
		})
		expect(config?.modeBindings?.code).toMatchObject({
			blocked: false,
			provider: "kilocode",
			modelId: "catalog-free",
		})
	})

	it("selects only explicitly confirmed free models from a catalog", () => {
		expect(
			selectConfirmedFreeModel({
				paid: { contextWindow: 1, supportsPromptCache: false, inputPrice: 1, outputPrice: 1 },
				suffixOnly: { contextWindow: 1, supportsPromptCache: false, inputPrice: 1, outputPrice: 1 },
				zeroPriced: { contextWindow: 1, supportsPromptCache: false, inputPrice: 0, outputPrice: 0 },
			}),
		).toBe("zeroPriced")
		expect(
			selectConfirmedFreeModel({
				flagged: { contextWindow: 1, supportsPromptCache: false, isFree: true },
			}),
		).toBe("flagged")
		expect(
			selectConfirmedFreeModel({
				paid: { contextWindow: 1, supportsPromptCache: false, inputPrice: 1, outputPrice: 1 },
			}),
		).toBeUndefined()
	})
})
