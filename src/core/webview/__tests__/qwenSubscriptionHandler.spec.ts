// kilocode_change - new file
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { QwenSubscriptionStatus } from "@roo-code/types"
import type { ExtensionContext } from "vscode"

import type { ClineProvider } from "../ClineProvider"

const browser = vi.hoisted(() => ({ openExternal: vi.fn(), writeText: vi.fn() }))
vi.mock("vscode", () => ({
	env: { openExternal: browser.openExternal, clipboard: { writeText: browser.writeText } },
	Uri: { parse: (url: string) => url },
}))

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((res) => {
		resolve = res
	})
	return { promise, resolve }
}

const idle = { connected: false, phase: "idle" } as const
const checking = { connected: false, phase: "checking" } as const
const waiting = { connected: false, phase: "waiting" } as const
const priorAccount = { connected: true, phase: "ready", email: "prior@example.test", plan: "plus" } as const

describe("Qwen subscription extension-to-webview messages", () => {
	let handle: (action: string) => Promise<void>
	let oauth: typeof import("../../../integrations/qwen-subscription/oauth")
	let status: typeof import("../../../integrations/qwen-subscription/status")
	let directory: string
	const post = vi.fn<(message: { type: string; qwenSubscriptionStatus: QwenSubscriptionStatus }) => void>()
	const messages = () => post.mock.calls.map(([message]) => message)
	const message = (qwenSubscriptionStatus: QwenSubscriptionStatus) => ({
		type: "qwenSubscriptionStatus",
		qwenSubscriptionStatus,
	})

	beforeEach(async () => {
		vi.resetModules()
		post.mockClear()
		browser.openExternal.mockReset().mockResolvedValue(true)
		browser.writeText.mockReset().mockResolvedValue(undefined)
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected fetch in webview test")))
		directory = await mkdtemp(join(tmpdir(), "qwen-webview-test-"))
		const store = new Map<string, string>()
		oauth = await import("../../../integrations/qwen-subscription/oauth")
		oauth.qwenSubscriptionOAuthManager.initialize({
			globalStorageUri: { fsPath: directory },
			secrets: {
				get: async (key: string) => store.get(key),
				store: async (key: string, value: string) => {
					store.set(key, value)
				},
				delete: async (key: string) => {
					store.delete(key)
				},
			},
		} as unknown as ExtensionContext)
		status = await import("../../../integrations/qwen-subscription/status")
		const { handleQwenSubscriptionMessage } = await import("../qwenSubscriptionHandler")
		const provider = { postMessageToWebview: post, log: vi.fn() } as unknown as ClineProvider
		handle = (action) => handleQwenSubscriptionMessage(provider, action)
	})

	afterEach(async () => {
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
		await rm(directory, { recursive: true, force: true })
	})

	it("does not reopen the browser or post a late device or success after cancel", async () => {
		const complete = deferred<void>()
		const callback =
			deferred<(info: import("../../../integrations/qwen-subscription/oauth").QwenDeviceInfo) => void>()
		vi.spyOn(oauth.qwenSubscriptionOAuthManager, "signIn").mockImplementation((onDevice) => {
			callback.resolve(onDevice)
			return complete.promise
		})
		const signIn = handle("qwenSubscriptionSignIn")
		const onDevice = await callback.promise
		await handle("qwenSubscriptionCancel")
		onDevice({ url: "https://example.test/authorize", userCode: "TEST-LATE", expiresAt: Date.now() + 60_000 })
		complete.resolve(undefined)
		await signIn

		expect(messages()).toEqual([message(waiting), message(checking), message(idle)])
		expect(browser.openExternal).not.toHaveBeenCalled()
	})

	it("does not overwrite cancelled state when a failed sign-in's authentication read returns late", async () => {
		const entered = deferred<void>()
		const authenticated = deferred<boolean>()
		const manager = oauth.qwenSubscriptionOAuthManager
		vi.spyOn(manager, "signIn").mockRejectedValueOnce(new Error("synthetic sign-in failure"))
		vi.spyOn(manager, "isAuthenticated").mockImplementationOnce(() => {
			entered.resolve(undefined)
			return authenticated.promise
		})

		const signIn = handle("qwenSubscriptionSignIn")
		await entered.promise
		await handle("qwenSubscriptionCancel")
		authenticated.resolve(false)
		await signIn

		expect(messages()).toEqual([message(waiting), message(checking), message(idle)])
	})

	it("does not restore the old account after logout and a different account check", async () => {
		let revision: string | undefined = "old-session"
		const manager = oauth.qwenSubscriptionOAuthManager
		vi.spyOn(manager, "getSessionRevision").mockImplementation(async () => revision)
		vi.spyOn(manager, "signOut").mockImplementation(async () => {
			revision = undefined
		})
		const entered = deferred<void>()
		const late = deferred<QwenSubscriptionStatus>()
		const newAccount = { connected: true, phase: "ready", email: "new@example.test", plan: "pro" } as const
		vi.spyOn(status, "getQwenSubscriptionStatus")
			.mockResolvedValueOnce(priorAccount)
			.mockImplementationOnce(() => {
				entered.resolve(undefined)
				return late.promise
			})
			.mockResolvedValueOnce(idle)
			.mockResolvedValueOnce(newAccount)

		await handle("qwenSubscriptionCheck")
		expect(messages().at(-1)).toEqual(message(priorAccount))
		const oldCheck = handle("qwenSubscriptionCheck")
		await entered.promise
		post.mockClear()
		await handle("qwenSubscriptionSignOut")
		revision = "new-session"
		await handle("qwenSubscriptionCheck")
		late.resolve(priorAccount)
		await oldCheck

		expect(messages()).toEqual([
			message(checking),
			message(idle),
			message({ connected: true, phase: "checking" }),
			message(newAccount),
		])
	})

	it("keeps manual verification usable after browser failure without posting OAuth secrets", async () => {
		const { QwenSubscriptionOAuthClient } = await import("../../../integrations/qwen-subscription/oauth-client")
		const client = QwenSubscriptionOAuthClient.prototype
		const userCode = "TEST-CODE"
		const deviceCode = "synthetic-private-device-code"
		const accessToken = "synthetic-private-access-token"
		const refreshToken = "synthetic-private-refresh-token"
		const expiresAt = Date.now() + 60_000
		vi.spyOn(client, "requestDeviceAuthorization").mockResolvedValue({
			device_code: deviceCode,
			user_code: userCode,
			expiresAt,
			expires_in: 60,
			interval: 5,
			verification_uri: "https://chat.qwen.ai/authorize",
			verification_uri_complete: `https://chat.qwen.ai/authorize?user_code=${userCode}`,
		})
		const entered = deferred<void>()
		const tokens = deferred<Awaited<ReturnType<typeof client.pollForToken>>>()
		vi.spyOn(client, "pollForToken").mockImplementation(() => {
			entered.resolve(undefined)
			return tokens.promise
		})
		vi.spyOn(client, "getUserInfo").mockResolvedValue({
			sub: "test",
			name: "Test",
			email: "test@example.test",
			member_type: "plus",
		})
		vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: "qwen3.8-max" }] })))
		browser.openExternal.mockRejectedValueOnce(new Error("synthetic browser failure"))

		const signIn = handle("qwenSubscriptionSignIn")
		await entered.promise
		const device = messages().at(-1)?.qwenSubscriptionStatus.device
		await handle("qwenSubscriptionOpenBrowser")
		await handle("qwenSubscriptionCopyCode")
		tokens.resolve({
			access_token: accessToken,
			refresh_token: refreshToken,
			token_type: "Bearer",
			scope: "model:invoke",
			expires_in: 3600,
		})
		await signIn

		expect(device).toEqual({ url: expect.stringContaining(userCode), userCode, expiresAt })
		expect(browser.openExternal.mock.calls).toEqual([[device?.url], [device?.url]])
		expect(browser.writeText.mock.calls).toEqual([[userCode]])
		expect(messages().map(({ qwenSubscriptionStatus }) => qwenSubscriptionStatus.phase)).toEqual([
			"waiting",
			"waiting",
			"checking",
			"ready",
		])
		const payload = JSON.stringify(messages())
		for (const secret of [deviceCode, accessToken, refreshToken]) expect(payload).not.toContain(secret)
	})
})
