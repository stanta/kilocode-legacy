// kilocode_change - new file
import { describe, expect, it, vi } from "vitest"
import { selectRoleAssignment, resolveRoleAssignment } from "../RoleProviderDefaults"
import type { RoleDefaultsFile } from "../../../utils/kilo-config-file"

const assignment = { provider: "openrouter", model: "example/model" }
const file = (block: unknown): RoleDefaultsFile => ({ status: "valid", block, path: "config.json" })
const missing: RoleDefaultsFile = { status: "missing" }

describe("role provider defaults", () => {
	it("prefers context-specific global defaults over project dialog defaults", () => {
		const result = selectRoleAssignment(
			{
				global: file({ cli: { roles: { code: assignment } } }),
				project: file({ dialogs: { roles: { code: { ...assignment, model: "project/model" } } } }),
			},
			"cli",
			"code",
		)
		expect(result).toMatchObject({ status: "valid", source: "global.cli.code", assignment })
	})

	it("inherits dialogs but never the other execution context", () => {
		const result = selectRoleAssignment(
			{
				global: file({
					cli: { roles: { code: assignment } },
					dialogs: { roles: { code: { ...assignment, model: "dialog/model" } } },
				}),
				project: missing,
			},
			"agents",
			"code",
		)
		expect(result).toMatchObject({
			status: "valid",
			source: "global.dialogs.code",
			assignment: { model: "dialog/model" },
		})
	})

	it("does not inherit through an invalid explicit assignment", () => {
		const result = selectRoleAssignment(
			{
				global: file({ dialogs: { roles: { code: assignment } } }),
				project: file({ dialogs: { roles: { code: { model: "incomplete" }, ask: assignment } } }),
			},
			"dialogs",
			"code",
		)
		expect(result).toMatchObject({ status: "invalid", source: "project.dialogs.code" })
	})

	it("isolates an invalid role from another role", () => {
		const result = selectRoleAssignment(
			{
				global: missing,
				project: file({ dialogs: { roles: { code: null, ask: assignment } } }),
			},
			"dialogs",
			"ask",
		)
		expect(result.status).toBe("valid")
	})

	it("rejects a misspelled profile field and secrets in model_config", () => {
		for (const value of [
			{ ...assignment, profile: "Work" },
			{ ...assignment, model_config: { openRouterApiKey: "not-a-model-setting" } },
		]) {
			expect(
				selectRoleAssignment(
					{ global: missing, project: file({ dialogs: { roles: { code: value } } }) },
					"dialogs",
					"code",
				).status,
			).toBe("invalid")
		}
	})

	it("resolves one chat profile and preserves zero and false without mutating it", async () => {
		const original = {
			name: "Work",
			id: "1",
			apiProvider: "openrouter" as const,
			openRouterModelId: "old",
			modelTemperature: 1,
		}
		const source = {
			listConfig: async () => [{ id: "1", name: "Work", apiProvider: "openrouter" as const }],
			resolveProfile: vi.fn(async () => original),
		}
		const selection = selectRoleAssignment(
			{
				global: missing,
				project: file({
					dialogs: {
						roles: {
							code: {
								...assignment,
								model_config: { modelTemperature: 0, enableReasoningEffort: false },
							},
						},
					},
				}),
			},
			"dialogs",
			"code",
		)
		expect(await resolveRoleAssignment(selection, source)).toMatchObject({
			status: "resolved",
			profileId: "1",
			settings: { openRouterModelId: "example/model", modelTemperature: 0, enableReasoningEffort: false },
		})
		expect(original.openRouterModelId).toBe("old")
		expect(original.modelTemperature).toBe(1)
	})

	it("rejects ambiguous profiles without resolving the first one", async () => {
		const source = {
			listConfig: async () => ["1", "2"].map((id) => ({ id, name: id, apiProvider: "openrouter" as const })),
			resolveProfile: vi.fn(async () => ({ name: "unexpected" })),
		}
		const selection = selectRoleAssignment(
			{ global: missing, project: file({ dialogs: { roles: { code: assignment } } }) },
			"dialogs",
			"code",
		)
		expect(await resolveRoleAssignment(selection, source)).toMatchObject({ status: "invalid" })
		expect(source.resolveProfile).not.toHaveBeenCalled()
	})
	it("distinguishes unreadable files from malformed and absent files", () => {
		const unreadable: RoleDefaultsFile = { status: "unreadable", path: "config.json" }
		expect(selectRoleAssignment({ global: unreadable, project: missing }, "dialogs", "code")).toMatchObject({
			status: "invalid",
			reason: expect.stringContaining("Cannot read configuration"),
		})
		expect(
			selectRoleAssignment(
				{ global: { status: "invalid", path: "config.json" }, project: missing },
				"dialogs",
				"code",
			),
		).toMatchObject({
			status: "invalid",
			reason: expect.stringContaining("Invalid configuration"),
		})
		expect(selectRoleAssignment({ global: missing, project: missing }, "dialogs", "code")).toEqual({
			status: "missing",
		})
	})

	it("isolates a malformed agents section from valid dialogs", () => {
		const result = selectRoleAssignment(
			{
				global: missing,
				project: file({ dialogs: { roles: { code: assignment } }, agents: "not-an-object" }),
			},
			"dialogs",
			"code",
		)
		expect(result).toMatchObject({ status: "valid", assignment })
	})
})
