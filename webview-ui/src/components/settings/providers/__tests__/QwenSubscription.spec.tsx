// kilocode_change - new file
import { fireEvent, render, screen } from "@testing-library/react"
import { QwenSubscription } from "../QwenSubscription"
import type { QwenSubscriptionStatus } from "@roo-code/types"

const mocks = vi.hoisted(() => ({ status: undefined as QwenSubscriptionStatus | undefined, post: vi.fn() }))
vi.mock("@src/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ qwenSubscriptionStatus: mocks.status, organizationAllowList: undefined }),
}))
vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: mocks.post } }))
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, values?: { model?: string }) => (values?.model ? `${values.model} unavailable` : key),
	}),
}))

describe("Qwen subscription settings", () => {
	beforeEach(() => {
		mocks.post.mockClear()
		mocks.status = undefined
	})
	it("keeps a missing selection visible without replacing it", () => {
		mocks.status = {
			connected: true,
			phase: "ready",
			models: { available: { contextWindow: 128000, supportsPromptCache: false } },
			catalogStale: true,
		}
		const set = vi.fn()
		render(
			<QwenSubscription
				apiConfiguration={{ apiProvider: "qwen-subscription", apiModelId: "missing" }}
				setApiConfigurationField={set}
			/>,
		)
		expect(screen.getByText("missing unavailable")).toBeTruthy()
		expect(screen.getByText("settings:qwenSubscription.stale")).toBeTruthy()
		expect(set).not.toHaveBeenCalled()
	})
	it("shows recovery controls and sends only action messages", () => {
		mocks.status = {
			connected: false,
			phase: "waiting",
			device: { url: "https://example.test/", userCode: "TEST", expiresAt: 9999999999999 },
		}
		render(
			<QwenSubscription
				apiConfiguration={{ apiProvider: "qwen-subscription" }}
				setApiConfigurationField={vi.fn()}
			/>,
		)
		fireEvent.click(screen.getByText("settings:qwenSubscription.copy"))
		fireEvent.click(screen.getByText("settings:qwenSubscription.cancel"))
		expect(mocks.post).toHaveBeenCalledWith({ type: "qwenSubscriptionCopyCode" })
		expect(mocks.post).toHaveBeenCalledWith({ type: "qwenSubscriptionCancel" })
	})
})
