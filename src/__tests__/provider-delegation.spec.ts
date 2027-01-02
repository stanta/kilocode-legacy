// npx vitest run __tests__/provider-delegation.spec.ts

import { describe, it, expect, vi } from "vitest"
import { RooCodeEventName } from "@roo-code/types"
import { ClineProvider } from "../core/webview/ClineProvider"

// kilocode_change start: delegation now resolves role defaults before opening the child.
vi.mock("../utils/kilo-config-file", () => ({
	readRoleDefaultsFiles: vi.fn(async () => ({ global: { status: "missing" }, project: { status: "missing" } })),
}))
// kilocode_change end

describe("ClineProvider.delegateParentAndOpenChild()", () => {
	it("persists parent delegation metadata and emits TaskDelegated", async () => {
		const providerEmit = vi.fn()
		const parentTask = {
			taskId: "parent-1",
			cwd: "/workspace",
			emit: vi.fn(),
			getSessionRuntimeConfig: () => ({}),
		} as any

		const updateTaskHistory = vi.fn()
		const removeClineFromStack = vi.fn().mockResolvedValue(undefined)
		const createTask = vi.fn().mockResolvedValue({ taskId: "child-1" })
		const handleModeSwitch = vi.fn().mockResolvedValue(undefined)
		const getTaskWithId = vi.fn().mockImplementation(async (id: string) => {
			if (id === "parent-1") {
				return {
					historyItem: {
						id: "parent-1",
						task: "Parent",
						tokensIn: 0,
						tokensOut: 0,
						totalCost: 0,
						childIds: [],
					},
				}
			}
			// child-1
			return {
				historyItem: {
					id: "child-1",
					task: "Do something",
					tokensIn: 0,
					tokensOut: 0,
					totalCost: 0,
				},
			}
		})

		const provider = {
			emit: providerEmit,
			getCurrentTask: vi.fn(() => parentTask),
			removeClineFromStack,
			createTask,
			getTaskWithId,
			updateTaskHistory,
			handleModeSwitch,
			log: vi.fn(),
			// kilocode_change start: minimal surface for the child snapshot resolution
			contextProxy: { getProviderSettings: () => ({}), getValue: () => undefined },
			getGlobalRuntimeBase: () => ({
				currentMode: "code",
				currentApiConfigName: "default",
				apiConfiguration: { apiProvider: "kilocode" },
			}),
			// No role defaults in this scenario (missing files) -> undefined snapshot, legacy path.
			prepareRoleSessionForTask: vi.fn(async () => undefined),
			// kilocode_change end
		} as unknown as ClineProvider

		const params = {
			parentTaskId: "parent-1",
			message: "Do something",
			initialTodos: [],
			mode: "code",
		}

		const child = await (ClineProvider.prototype as any).delegateParentAndOpenChild.call(provider, params)

		expect(child.taskId).toBe("child-1")

		// Invariant: parent closed before child creation
		expect(removeClineFromStack).toHaveBeenCalledTimes(1)
		// Child task is created with initialStatus: "active" to avoid race conditions, plus its
		// own initial mode/context; with no role defaults the legacy null snapshot path is used. // kilocode_change
		expect(createTask).toHaveBeenCalledWith(
			"Do something",
			undefined,
			parentTask,
			expect.objectContaining({ initialTodos: [], initialStatus: "active", initialMode: "code" }),
		)

		// Metadata persistence - parent gets "delegated" status (child status is set at creation via initialStatus)
		expect(updateTaskHistory).toHaveBeenCalledTimes(1)

		// Parent set to "delegated"
		const parentSaved = updateTaskHistory.mock.calls[0][0]
		expect(parentSaved).toEqual(
			expect.objectContaining({
				id: "parent-1",
				status: "delegated",
				delegatedToId: "child-1",
				awaitingChildId: "child-1",
				childIds: expect.arrayContaining(["child-1"]),
			}),
		)

		// Event emission (provider-level)
		expect(providerEmit).toHaveBeenCalledWith(RooCodeEventName.TaskDelegated, "parent-1", "child-1")

		// Mode switch
		expect(handleModeSwitch).toHaveBeenCalledWith("code")
	})
})
