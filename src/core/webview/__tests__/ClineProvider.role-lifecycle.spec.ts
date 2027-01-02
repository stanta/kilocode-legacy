// kilocode_change - new file
import { EventEmitter } from "events"

import { ORGANIZATION_ALLOW_ALL, RooCodeEventName, type HistoryItem, type ProviderSettings } from "@roo-code/types"

import { ClineProvider } from "../ClineProvider"
import { Task } from "../../task/Task"
import { readRoleDefaultsFiles } from "../../../utils/kilo-config-file"
import { getKilocodeDefaultModel } from "../../../api/providers/kilocode/getKilocodeDefaultModel"

vi.mock("../../ignore/RooIgnoreController")
vi.mock("@roo-code/telemetry", () => ({
	TelemetryService: {
		instance: {
			captureTaskCreated: vi.fn(),
			captureTaskRestarted: vi.fn(),
			captureModeSwitch: vi.fn(),
			updateIdentity: vi.fn(),
		},
	},
}))
vi.mock("../../../utils/kilo-config-file", () => ({ readRoleDefaultsFiles: vi.fn() }))
vi.mock("../../../api/providers/kilocode/getKilocodeDefaultModel", () => ({
	getKilocodeDefaultModel: vi.fn(async () => ({ defaultModel: "paid-default", defaultFreeModel: "free-model" })),
}))
// Keep every fallback path local: no live catalog fetches. // kilocode_change
vi.mock("../../../api/providers/fetchers/modelCache", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getModels: vi.fn(async () => ({})),
}))

const base: ProviderSettings = {
	apiProvider: "openai",
	openAiModelId: "base",
	openAiApiKey: "base-secret",
}
const profile = { id: "profile-1", name: "default", ...base }

function setDefaults(architect = "architect-original", code = "code-original") {
	vi.mocked(readRoleDefaultsFiles).mockResolvedValue({
		global: { status: "missing" },
		project: {
			status: "valid",
			block: {
				dialogs: {
					roles: {
						code: { provider: "openai", model: code },
						architect: { provider: "openai", model: architect },
					},
				},
			},
		},
	} as Awaited<ReturnType<typeof readRoleDefaultsFiles>>)
}

function fixture() {
	let history: HistoryItem[] = []
	let storedProfile = { ...profile }
	const write = vi.fn(async (_key: string, value: unknown) => {
		history = value as HistoryItem[]
	})
	const context = { globalStorageUri: { fsPath: "/tmp" } }
	// Leave the real provider lifecycle, stack, Task and handler factory in place.
	const provider: ClineProvider = Object.assign(Object.setPrototypeOf(new EventEmitter(), ClineProvider.prototype), {
		context,
		clineStack: [],
		taskEventListeners: new Map(),
		pendingOperations: new Map(),
		modeSwitchChain: undefined,
		kiloCodeTaskHistoryVersion: 0,
		contextProxy: {
			globalStorageUri: context.globalStorageUri,
			getValue: (key: string) => (key === "taskHistory" ? history : undefined),
			getProviderSettings: () => ({ ...base }),
			setValue: write,
		},
		providerSettingsManager: {
			listConfig: vi.fn(async () => [{ id: profile.id, name: storedProfile.name, apiProvider: "openai" }]),
			resolveProfile: vi.fn(async () => ({ ...storedProfile })),
			getModeConfigId: vi.fn(async () => undefined),
		},
		customModesManager: { getCustomModes: async () => [] },
		setValues: async () => {},
		log: vi.fn(),
		postStateToWebview: vi.fn(),
		getState: async () => ({
			apiConfiguration: provider.getCurrentTask()?.getSessionApiConfiguration() ?? base,
			mode: provider.getCurrentTask()?.taskMode ?? "code",
			customModes: [],
			organizationAllowList: ORGANIZATION_ALLOW_ALL,
		}),
	})
	Object.defineProperty(provider, "cwd", { value: "/workspace" })
	return {
		provider,
		history: () => history,
		setProfile: (settings: typeof profile) => {
			storedProfile = settings
		},
	}
}

function row(task: Task): HistoryItem {
	return {
		id: task.taskId,
		number: 1,
		ts: Date.now(),
		task: "test",
		tokensIn: 0,
		tokensOut: 0,
		totalCost: 0,
		mode: task.taskMode,
		apiConfigName: task.taskApiConfigName,
		sessionRuntimeConfig: task.getSessionRuntimeConfig(),
	}
}

// Queue one gated taskHistory write per call; release() unblocks the oldest pending write.
function gateHistoryWrites(provider: ClineProvider) {
	const original = provider.updateTaskHistory.bind(provider)
	const gates: Array<() => void> = []
	const spy = vi.spyOn(provider, "updateTaskHistory").mockImplementation(async (item) => {
		await new Promise<void>((resolve) => gates.push(resolve))
		return original(item)
	})
	return {
		pending: () => gates.length,
		release: () => gates.shift()?.(),
		restore: () => spy.mockRestore(),
	}
}

// Wait until ALL queued transactions settle, releasing gated history writes as they arrive.
async function drain(gates: { pending: () => number; release: () => void }, promises: Promise<unknown>[]) {
	let remaining = promises.length
	promises.forEach((p) =>
		p.then(
			() => remaining--,
			() => remaining--,
		),
	)
	for (let i = 0; i < 400 && remaining > 0; i++) {
		await new Promise((resolve) => setTimeout(resolve, 1))
		if (gates.pending() > 0) gates.release()
	}
	if (remaining > 0) throw new Error("Session transactions did not drain (possible deadlock)")
}

describe("dialog role lifecycle", () => {
	let startTaskSpy: ReturnType<typeof vi.spyOn>
	beforeEach(() => {
		vi.clearAllMocks()
		setDefaults()
		// The real Task stays in play for bindings/history; only the network-facing loop is stubbed.
		startTaskSpy = vi.spyOn(Task.prototype as any, "startTask").mockResolvedValue(undefined)
	})
	afterEach(() => startTaskSpy.mockRestore())

	it("keeps the previous role and working handler when the history write fails", async () => {
		const { provider, history } = fixture()
		const task = await provider.createTask("test", undefined, undefined, { startTask: false } as never)
		await provider.updateTaskHistory(row(task))
		const beforeHandler = task.api
		const switched = vi.fn()
		task.on(RooCodeEventName.TaskModeSwitched, switched)
		vi.spyOn(provider, "updateTaskHistory").mockRejectedValue(new Error("write failed"))

		await expect(provider.handleModeSwitch("architect")).rejects.toThrow("write failed")

		expect(task.taskMode).toBe("code")
		// The restored handler must still serve the pre-switch role, not the failed target.
		expect(task.api).not.toBe(beforeHandler)
		expect(task.api.getModel().id).toBe(beforeHandler.getModel().id)
		expect(task.getSessionApiConfiguration().openAiModelId).toBe("code-original")
		expect(history()[0].mode).toBe("code")
		expect(switched).not.toHaveBeenCalled()
		expect(provider.getRuntimeProviderProfile().apiConfiguration.openAiModelId).toBe("code-original")
	})

	it("restores manual role edits across A→B→A and keeps the last rapid switch", async () => {
		const { provider, history, setProfile } = fixture()
		const task = await provider.createTask("test", undefined, undefined, { startTask: false } as never)
		await provider.updateTaskHistory(row(task))

		await provider.handleModeSwitch("architect")
		await provider.updateSessionModelConfiguration("default", { ...base, openAiModelId: "architect-manual" })
		await provider.handleModeSwitch("code")
		expect(task.api.getModel().id).toBe("code-original")

		// Rapid architect/code switches queued behind gated history writes: the last request wins.
		const gates = gateHistoryWrites(provider)
		const switch1 = provider.handleModeSwitch("architect")
		const switch2 = provider.handleModeSwitch("code")
		await drain(gates, [switch1, switch2])
		gates.restore()

		expect(task.taskMode).toBe("code")
		expect(history()[0].mode).toBe("code")
		// The queued architect switch applied first and never clobbered the final one.
		expect(task.getSessionRuntimeConfig().modeBindings?.architect?.modelId).toBe("architect-manual")

		// Re-entering architect restores the manual edit of that role only.
		await provider.handleModeSwitch("architect")
		expect(task.api.getModel().id).toBe("architect-manual")

		// History restore never rereads JSON defaults and keeps credentials out of persisted rows.
		setDefaults("architect-changed", "code-changed")
		setProfile({
			...profile,
			name: "renamed",
			openAiModelId: "changed-profile-model",
			openAiApiKey: "rotated-secret",
			modelTemperature: 1,
		})
		const stored = history()[0]
		expect(JSON.stringify(stored)).not.toMatch(/base-secret|rotated-secret/)
		const reopened = await provider.createTaskWithHistoryItem(stored, { startTask: false })
		expect(reopened.taskMode).toBe("architect")
		expect(reopened.api.getModel().id).toBe("architect-manual")
		await provider.handleModeSwitch("code")
		expect(reopened.api.getModel().id).toBe("code-original")
		expect(reopened.getSessionApiConfiguration()).toMatchObject({ openAiApiKey: "rotated-secret" })
		expect(readRoleDefaultsFiles).toHaveBeenCalledTimes(1)
	})

	it("rejects a manual edit when the active task changed while its state read was pending", async () => {
		const { provider } = fixture()
		const task = await provider.createTask("test", undefined, undefined, { startTask: false } as never)
		await provider.updateTaskHistory(row(task))
		await provider.handleModeSwitch("architect")

		// Make the allow-list state read slow, then replace the active task while it is pending.
		let releaseState: (() => void) | undefined
		const originalGetState = provider.getState.bind(provider)
		vi.spyOn(provider, "getState").mockImplementation(async () => {
			const state = await originalGetState()
			if (!releaseState) {
				await new Promise<void>((resolve) => {
					releaseState = resolve
				})
			}
			return state
		})
		const edit = provider.updateSessionModelConfiguration("default", {
			...base,
			openAiModelId: "stale-architect-edit",
		})
		await new Promise((resolve) => setTimeout(resolve, 0))
		// The user opens a brand-new chat while the stale edit is still in flight.
		const fresh = await provider.createTask("fresh", undefined, undefined, { startTask: false } as never)
		releaseState?.()

		await expect(edit).rejects.toThrow(/changed/i)
		// The superseded session keeps its original binding; the stale edit never lands anywhere.
		expect(task.getSessionRuntimeConfig().modeBindings?.architect?.apiConfiguration.openAiModelId).toBe(
			"architect-original",
		)
		expect(fresh.api.getModel().id).not.toBe("stale-architect-edit")
	})

	it("gives the child a fresh snapshot from global defaults and restores the parent on return", async () => {
		const { provider } = fixture()
		const parent = await provider.createTask("parent", undefined, undefined, { startTask: false } as never)
		await parent.overwriteApiConversationHistory([])
		await provider.updateTaskHistory(row(parent))

		// Parent makes role-local manual edits.
		await provider.handleModeSwitch("architect")
		await provider.updateSessionModelConfiguration("default", { ...base, openAiModelId: "parent-architect-manual" })
		await provider.handleModeSwitch("code")
		await provider.updateSessionModelConfiguration("default", { ...base, openAiModelId: "parent-code-manual" })

		// JSON changed after the parent session started: the child must see the new default.
		setDefaults("architect-new", "code-new")

		const child = await provider.delegateParentAndOpenChild({
			parentTaskId: parent.taskId,
			message: "child",
			initialTodos: [],
			mode: "architect",
		})

		// Child: fresh defaults, never the parent's manual binding.
		expect(child.taskMode).toBe("architect")
		expect(child.api.getModel().id).toBe("architect-new")
		expect(child.taskId).not.toBe(parent.taskId)
		// The parent's session snapshot keeps its own manual bindings for both roles.
		expect(parent.getSessionRuntimeConfig().modeBindings?.architect?.modelId).toBe("parent-architect-manual")
		expect(parent.getSessionRuntimeConfig().modeBindings?.code?.modelId).toBe("parent-code-manual")

		// Return via history restoration of the parent snapshot (no JSON reread).
		const { historyItem } = await provider.getTaskWithId(parent.taskId)
		expect(historyItem.status).toBe("delegated")
		const reopened = await provider.createTaskWithHistoryItem(historyItem, { startTask: false })
		expect(reopened.taskId).toBe(parent.taskId)
		expect(reopened.taskMode).toBe("code")
		expect(reopened.api.getModel().id).toBe("parent-code-manual")
		await provider.handleModeSwitch("architect")
		expect(reopened.api.getModel().id).toBe("parent-architect-manual")
		expect(readRoleDefaultsFiles).toHaveBeenCalledTimes(2)
	})

	it("keeps a child blocked without inference when its role has no free fallback, and the parent recoverable", async () => {
		const { provider } = fixture()
		const parent = await provider.createTask("parent", undefined, undefined, { startTask: false } as never)
		await parent.overwriteApiConversationHistory([])
		await provider.updateTaskHistory(row(parent))
		const parentHandler = parent.api

		// Child role is invalid and no free model exists -> blocked snapshot with diagnostics.
		vi.mocked(getKilocodeDefaultModel).mockResolvedValue({ defaultModel: "paid-default" } as never)
		vi.mocked(readRoleDefaultsFiles).mockResolvedValue({
			global: { status: "missing" },
			project: {
				status: "valid",
				block: { dialogs: { roles: { architect: { provider: "nonexistent-provider", model: "x" } } } },
			},
		} as Awaited<ReturnType<typeof readRoleDefaultsFiles>>)

		const child = await provider.delegateParentAndOpenChild({
			parentTaskId: parent.taskId,
			message: "child",
			initialTodos: [],
			mode: "architect",
		})

		expect(child.taskMode).toBe("architect")
		expect(child.getSessionRuntimeConfig().modeBindings?.architect).toMatchObject({ blocked: true })
		// Blocked role never issues inference and never silently uses the paid default.
		await expect(child.attemptApiRequest().next()).rejects.toThrow(/free model|blocked/i)
		expect(JSON.stringify(child.getSessionRuntimeConfig())).not.toMatch(/paid-default/)

		// The delegation state still allows restoring the parent without message loss.
		const { historyItem } = await provider.getTaskWithId(parent.taskId)
		expect(historyItem.status).toBe("delegated")
		const reopened = await provider.createTaskWithHistoryItem(historyItem, { startTask: false })
		expect(reopened.taskId).toBe(parent.taskId)
		expect(reopened.api.getModel().id).toBe(parentHandler.getModel().id)
		expect(reopened.taskMode).toBe("code")
	})

	it("treats unknown snapshot versions as legacy instead of partially applying them", async () => {
		const { provider, history } = fixture()
		const task = await provider.createTask("test", undefined, undefined, { startTask: false } as never)
		await provider.updateTaskHistory(row(task))
		const future = {
			...history()[0],
			sessionRuntimeConfig: {
				...(history()[0].sessionRuntimeConfig as object),
				version: 3,
			},
		} as unknown as HistoryItem

		const reopened = await provider.createTaskWithHistoryItem(future, { startTask: false })
		// The unknown snapshot is discarded entirely (never partially applied); restoration proceeds
		// through the honest legacy apiConfigName path.
		expect(reopened.getSessionRuntimeConfig().version).toBe(1)
		expect(reopened.taskMode).toBe("code")
		expect(reopened.api.getModel().id).toBe("base")
		expect(provider.log).toHaveBeenCalledWith(expect.stringContaining("unsupported version 3"))
	})
})
