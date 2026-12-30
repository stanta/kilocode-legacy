// kilocode_change - new file
import { describe, expect, it, vi } from "vitest"
import { prepareRoleSession, persistedRoleSession, hydrateRoleSession } from "../RoleProviderSession"
import type { ProviderSettings } from "@roo-code/types"
import type { RoleDefaultsFile } from "../../../utils/kilo-config-file"

const profile = { name: "Work", id: "p1", apiProvider: "openrouter" as const, openRouterApiKey: "secret", openRouterModelId: "old", modelTemperature: 1 }
const profiles = {
	listConfig: async () => [{ id: "p1", name: "Work", apiProvider: "openrouter" as const }],
	resolveProfile: async () => profile,
	getModeConfigId: async () => undefined,
}
const missing: RoleDefaultsFile = { status: "missing" }
const file = (block: unknown): RoleDefaultsFile => ({ status: "valid", block, path: "config.json" })
const settings: ProviderSettings = { apiProvider: "openrouter", openRouterModelId: "old" }
const base = { name: "Work", settings }
const common = { context: "dialogs" as const, mode: "code", customModes: [], profiles, base, allowed: () => true, warn: vi.fn() }

describe("role session snapshot", () => {
	it("prepares unvisited roles and preserves model configuration across history restoration", async () => {
		const config = await prepareRoleSession({
			...common,
			files: { global: missing, project: file({ dialogs: { roles: {
				code: { provider: "openrouter", model: "code-model", model_config: { modelTemperature: 0 } },
				architect: { provider: "openrouter", model: "architect-model" },
			} } }) },
			freeModel: async () => undefined,
		})
		expect(config?.modeBindings?.architect.modelId).toBe("architect-model")
		expect(config?.modeBindings?.code.apiConfiguration.modelTemperature).toBe(0)
		if (!config) throw new Error("Expected session")
		const saved = persistedRoleSession(config)
		expect(JSON.stringify(saved)).not.toContain("secret")
		expect(saved.modeBindings?.code.profileId).toBe("p1")
		const restored = await hydrateRoleSession(saved, { ...profiles, resolveProfile: async () => ({ ...profile, openRouterModelId: "changed", modelTemperature: 2, openRouterApiKey: "rotated" }) })
		expect(restored.modeBindings?.code.apiConfiguration).toMatchObject({ openRouterModelId: "code-model", modelTemperature: 0, openRouterApiKey: "rotated" })
		expect(restored.modeBindings?.architect.modelId).toBe("architect-model")
	})

	it("blocks a role if no confirmed free model exists", async () => {
		const config = await prepareRoleSession({
			...common,
			files: { global: missing, project: file({ dialogs: { roles: { code: { provider: "openrouter", model: "x", provideer_profile: "absent" } } } }) },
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
		expect(config?.modeBindings?.code).toMatchObject({ blocked: false, provider: "kilocode", modelId: "confirmed-free" })
	})

	it("keeps the existing path when no role defaults are present", async () => {
		expect(await prepareRoleSession({ ...common, files: { global: missing, project: missing }, freeModel: async () => undefined })).toBeUndefined()
	})
})
