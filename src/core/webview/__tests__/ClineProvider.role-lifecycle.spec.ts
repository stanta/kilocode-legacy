// kilocode_change - new file
import type { HistoryItem, ProviderSettings } from "@roo-code/types"
import { EventEmitter } from "events"

import { ClineProvider } from "../ClineProvider"
import { Task } from "../../task/Task"
import { readRoleDefaultsFiles } from "../../../utils/kilo-config-file"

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

const base: ProviderSettings = { apiProvider: "openai", openAiModelId: "base", openAiApiKey: "base-secret" }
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
		cwd: "/workspace",
		clineStack: [],
		taskEventListeners: new Map(),
		pendingOperations: new Map(),
		modeSwitchRevision: 0,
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
			organizationAllowList: "*",
		}),
	})
	write.mockImplementation(async (key, value) => {
		if (key === "taskHistory") history = value as HistoryItem[]
	})
	return {
		provider,
		write,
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

describe("dialog role lifecycle", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		setDefaults()
	})

	it("keeps the previous role and real handler when the history write fails", async () => {
		const { provider, write, history } = fixture()
		const task = await provider.createTask("test", undefined, undefined, { startTask: false } as never)
		await provider.updateTaskHistory(row(task))
		const handler = task.api
		const switched = vi.fn()
		task.on("taskModeSwitched", switched)
		write.mockImplementation(async (key) => {
			if (key === "taskHistory") throw new Error("write failed")
		})
		await expect(provider.handleModeSwitch("architect")).rejects.toThrow("write failed")
		expect(task.taskMode).toBe("code")
		expect(task.api).toBe(handler)
		expect(history()[0].mode).toBe("code")
		expect(switched).not.toHaveBeenCalled()
	})

	it("reopens all saved roles with credentials only from their stable profile IDs", async () => {
		const { provider, history, setProfile } = fixture()
		const task = await provider.createTask("test", undefined, undefined, { startTask: false } as never)
		await provider.updateSessionModelConfiguration("default", {
			...base,
			openAiModelId: "manual",
			modelTemperature: 0,
		})
		await provider.updateTaskHistory(row(task))
		setDefaults("architect-changed")
		setProfile({
			...profile,
			name: "renamed",
			openAiModelId: "changed-profile",
			openAiApiKey: "rotated",
			modelTemperature: 1,
		})
		const restored = await provider.createTaskWithHistoryItem(history()[0], { startTask: false })
		await provider.handleModeSwitch("architect")
		expect(restored.api.getModel().id).toBe("architect-original")
		await provider.handleModeSwitch("code")
		expect(restored.api.getModel().id).toBe("manual")
		expect(restored.getSessionApiConfiguration()).toMatchObject({ openAiApiKey: "rotated", modelTemperature: 0 })
		expect(JSON.stringify(history())).not.toMatch(/base-secret|rotated/)
		expect(readRoleDefaultsFiles).toHaveBeenCalledTimes(1)
	})
})
