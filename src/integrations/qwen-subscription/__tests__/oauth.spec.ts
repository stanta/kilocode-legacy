// kilocode_change - new file
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ExtensionContext } from "vscode"
import { QwenSubscriptionOAuthClient } from "../oauth-client"
import { QwenSubscriptionOAuthManager, QWEN_SUBSCRIPTION_CREDENTIALS_KEY } from "../oauth"

describe("Qwen subscription session", () => {
	let directory: string
	let secrets: Map<string, string>
	let client: QwenSubscriptionOAuthClient
	let manager: QwenSubscriptionOAuthManager
	const tokens = { access_token: "access", refresh_token: "refresh", token_type: "Bearer" as const, scope: "model:invoke profile:read", expires_in: 3600 }
	beforeEach(async () => {
		directory = await mkdtemp(path.join(tmpdir(), "qwen-subscription-"))
		secrets = new Map()
		client = new QwenSubscriptionOAuthClient()
		vi.spyOn(client, "requestDeviceAuthorization").mockResolvedValue({
			device_code: "private", user_code: "ABCD-EFGH", verification_uri: "https://chat.qwen.ai/authorize",
			verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=ABCD-EFGH", expires_in: 600, interval: 5, expiresAt: Date.now()+600000,
		})
		vi.spyOn(client, "pollForToken").mockResolvedValue(tokens)
		vi.spyOn(client, "refreshToken").mockResolvedValue({ ...tokens, access_token: "new", refresh_token: "rotated" })
		vi.spyOn(client, "revokeToken").mockResolvedValue(undefined)
		manager = new QwenSubscriptionOAuthManager(client)
		manager.initialize({ globalStorageUri: { fsPath: directory }, secrets: {
			get: async (key: string) => secrets.get(key),
			store: async (key: string, value: string) => { secrets.set(key, value) },
			delete: async (key: string) => { secrets.delete(key) },
		} } as unknown as ExtensionContext)
	})
	afterEach(async () => { await rm(directory, { recursive: true, force: true }); vi.restoreAllMocks() })
	it("stores tokens without exposing device code; coalesces rejected-token refresh", async () => {
		const callback = vi.fn()
		await manager.signIn(callback)
		expect(callback).toHaveBeenCalledWith(expect.objectContaining({ userCode: "ABCD-EFGH" }))
		expect(secrets.get(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).not.toContain("private")
		const first = await manager.getAccess()
		const results = await Promise.all([manager.getAccess(first), manager.getAccess(first)])
		expect(results.map((result) => result.token)).toEqual(["new", "new"])
		expect(client.refreshToken).toHaveBeenCalledTimes(1)
		await manager.signOut()
		expect(await manager.isAuthenticated()).toBe(false)
		expect(client.revokeToken).toHaveBeenCalledWith("rotated")
	})
	it("does not commit a cancelled device exchange", async () => {
		await expect(manager.signIn(() => manager.cancelSignIn())).rejects.toThrow()
		expect(await manager.isAuthenticated()).toBe(false)
	})
})
