// kilocode_change - new file
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ExtensionContext } from "vscode"
import { QwenSubscriptionOAuthClient, QwenSubscriptionOAuthError, type QwenSubscriptionTokens } from "../oauth-client"
import {
	QwenSubscriptionOAuthManager,
	QWEN_SUBSCRIPTION_CREDENTIALS_KEY,
	subscribeQwenSubscriptionSessionInvalidation,
} from "../oauth"
import { getQwenOAuthConfig } from "../oauth-config"

type StoredSession = {
	revision: string
	access_token: string
	refresh_token: string
	token_type: "Bearer"
	scope: string
	expires_in: number
	expiresAt: number
	clientId: string
	baseUrl: string
}

type SecretStorageMock = {
	get: ReturnType<typeof vi.fn>
	store: ReturnType<typeof vi.fn>
	delete: ReturnType<typeof vi.fn>
}

function createStorage(store: Map<string, string>): SecretStorageMock {
	return {
		get: vi.fn(async (key: string) => store.get(key)),
		store: vi.fn(async (key: string, value: string) => {
			store.set(key, value)
		}),
		delete: vi.fn(async (key: string) => {
			store.delete(key)
		}),
	}
}

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

describe("Qwen subscription session", () => {
	let directory: string
	let secrets: Map<string, string>
	let storage: SecretStorageMock
	let client: QwenSubscriptionOAuthClient
	let manager: QwenSubscriptionOAuthManager
	const tokens = {
		access_token: "access",
		refresh_token: "refresh",
		token_type: "Bearer" as const,
		scope: "model:invoke profile:read",
		expires_in: 3600,
	}
	const config = getQwenOAuthConfig()

	const context = (secretStorage: SecretStorageMock = storage, storageDirectory = directory) =>
		({
			globalStorageUri: { fsPath: storageDirectory },
			secrets: secretStorage,
		}) as unknown as ExtensionContext

	const storeSession = (overrides: Partial<StoredSession> = {}) => {
		const session: StoredSession = {
			revision: "rev-1",
			access_token: "access",
			refresh_token: "refresh",
			token_type: "Bearer",
			scope: "model:invoke profile:read",
			expires_in: 3600,
			expiresAt: Date.now() + 3_600_000,
			clientId: config.clientId,
			baseUrl: config.baseUrl,
			...overrides,
		}
		secrets.set(QWEN_SUBSCRIPTION_CREDENTIALS_KEY, JSON.stringify({ session }))
		return session
	}
	const readStored = () =>
		JSON.parse(secrets.get(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)!) as { session?: StoredSession; attempt?: string }

	beforeEach(async () => {
		directory = await mkdtemp(path.join(tmpdir(), "qwen-subscription-"))
		secrets = new Map()
		storage = createStorage(secrets)
		client = new QwenSubscriptionOAuthClient()
		vi.spyOn(client, "requestDeviceAuthorization").mockResolvedValue({
			device_code: "private",
			user_code: "ABCD-EFGH",
			verification_uri: "https://chat.qwen.ai/authorize",
			verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=ABCD-EFGH",
			expires_in: 600,
			interval: 5,
			expiresAt: Date.now() + 600000,
		})
		vi.spyOn(client, "pollForToken").mockResolvedValue(tokens)
		vi.spyOn(client, "refreshToken").mockResolvedValue({ ...tokens, access_token: "new", refresh_token: "rotated" })
		vi.spyOn(client, "getUserInfo").mockResolvedValue({
			sub: "user-1",
			name: "Name",
			email: "user@example.com",
			member_type: "plus",
		})
		vi.spyOn(client, "revokeToken").mockResolvedValue(undefined)
		manager = new QwenSubscriptionOAuthManager(client)
		manager.initialize(context())
	})

	afterEach(async () => {
		vi.restoreAllMocks()
		await rm(directory, { recursive: true, force: true })
	})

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

	it("does not commit a cancelled device exchange and clears the attempt marker", async () => {
		await expect(manager.signIn(() => manager.cancelSignIn())).rejects.toThrow()
		expect(await manager.isAuthenticated()).toBe(false)
		expect(secrets.get(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBeUndefined()
		expect(client.pollForToken).not.toHaveBeenCalled()
	})

	it("refreshes inside the 30s skew, rotates the pair, and preserves the session revision", async () => {
		storeSession({ expiresAt: Date.now() + 20_000 })
		const access = await manager.getAccess()
		expect(access).toEqual({ token: "new", revision: "rev-1" })
		expect(client.refreshToken).toHaveBeenCalledWith("refresh", expect.any(AbortSignal))
		expect(readStored().session).toMatchObject({
			access_token: "new",
			refresh_token: "rotated",
			revision: "rev-1",
			expires_in: 3600,
		})

		storeSession({
			revision: "rev-2",
			access_token: "fresh",
			refresh_token: "fresh-refresh",
			expiresAt: Date.now() + 40_000,
		})
		vi.mocked(client.refreshToken).mockClear()
		expect(await manager.getAccess()).toEqual({ token: "fresh", revision: "rev-2" })
		expect(client.refreshToken).not.toHaveBeenCalled()
	})

	it.each([402, 403, 429, 500, 503])("retains stored credentials when refresh fails with HTTP %i", async (status) => {
		storeSession({ expiresAt: Date.now() + 1000 })
		vi.mocked(client.refreshToken).mockRejectedValueOnce(
			new QwenSubscriptionOAuthError("invalid_grant", status, "server secret-token"),
		)
		await expect(manager.getAccess()).rejects.toMatchObject({ status })
		expect(readStored().session).toMatchObject({ refresh_token: "refresh", access_token: "access" })
	})

	it("retains stored credentials on transient refresh errors but clears them on invalid_grant", async () => {
		storeSession({ expiresAt: Date.now() + 1000 })
		vi.mocked(client.refreshToken).mockRejectedValueOnce(
			new QwenSubscriptionOAuthError("network_error", undefined, "private upstream detail"),
		)
		await expect(manager.getAccess()).rejects.toMatchObject({ code: "network_error" })
		expect(readStored().session?.refresh_token).toBe("refresh")

		vi.mocked(client.refreshToken).mockRejectedValueOnce(new QwenSubscriptionOAuthError("invalid_grant", 400))
		await expect(manager.getAccess()).rejects.toMatchObject({ code: "invalid_grant" })
		expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)
	})

	it("serializes refresh across independent managers with a real cross-window lock and re-reads after locking", async () => {
		storeSession({ expiresAt: Date.now() - 1000, revision: "rev-shared" })
		const sharedStorage = createStorage(secrets)
		const clientA = new QwenSubscriptionOAuthClient()
		const clientB = new QwenSubscriptionOAuthClient()
		const refreshResult = deferred<QwenSubscriptionTokens>()
		const refreshA = vi.spyOn(clientA, "refreshToken").mockReturnValue(refreshResult.promise)
		const refreshB = vi.spyOn(clientB, "refreshToken").mockResolvedValue({
			...tokens,
			access_token: "from-b",
			refresh_token: "refresh-b",
		})
		const managerA = new QwenSubscriptionOAuthManager(clientA)
		const managerB = new QwenSubscriptionOAuthManager(clientB)
		managerA.initialize(context(sharedStorage))
		managerB.initialize(context(sharedStorage))

		const first = managerA.getAccess()
		await vi.waitFor(() => expect(refreshA).toHaveBeenCalledTimes(1))
		await vi.waitFor(async () => {
			expect(await readdir(directory)).toContain("qwen-subscription-session.lock")
		})
		expect(await readdir(path.join(directory, "qwen-subscription-session.lock"))).toEqual([])
		expect(await readdir(directory)).toEqual(["qwen-subscription-session.lock"])

		const second = managerB.getAccess()
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(refreshB).not.toHaveBeenCalled()
		refreshResult.resolve({ ...tokens, access_token: "from-a", refresh_token: "refresh-a" })
		const [firstAccess, secondAccess] = await Promise.all([first, second])
		expect(firstAccess.token).toBe("from-a")
		expect(secondAccess.token).toBe("from-a")
		expect(refreshA).toHaveBeenCalledTimes(1)
		expect(refreshB).not.toHaveBeenCalled()
		expect(readStored().session).toMatchObject({
			revision: "rev-shared",
			access_token: "from-a",
			refresh_token: "refresh-a",
		})
		expect(await readdir(directory)).toEqual([])
	})

	it("rejects stale rejected access after an account switch without refreshing the new session", async () => {
		await manager.signIn(vi.fn())
		const oldAccess = await manager.getAccess()
		vi.mocked(client.pollForToken).mockResolvedValueOnce({
			...tokens,
			access_token: "second",
			refresh_token: "second-refresh",
		})
		await manager.signIn(vi.fn())
		vi.mocked(client.refreshToken).mockClear()
		await expect(manager.getAccess(oldAccess)).rejects.toMatchObject({ code: "session_changed" })
		await expect(manager.assertCurrent(oldAccess)).rejects.toMatchObject({ code: "session_changed" })
		expect(client.refreshToken).not.toHaveBeenCalled()
		expect((await manager.getAccess()).token).toBe("second")
	})

	it("does not overwrite a changed secret when an in-flight refresh succeeds", async () => {
		storeSession({ expiresAt: Date.now() - 1000, revision: "rev-a", refresh_token: "refresh-a" })
		const pending = deferred<QwenSubscriptionTokens>()
		vi.mocked(client.refreshToken).mockReturnValue(pending.promise)
		const access = manager.getAccess().catch((error) => error)
		await vi.waitFor(() => expect(client.refreshToken).toHaveBeenCalled())
		storeSession({ revision: "rev-b", access_token: "access-b", refresh_token: "refresh-b" })
		pending.resolve({ ...tokens, access_token: "late", refresh_token: "late-refresh" })
		expect(await access).toMatchObject({ code: "session_changed" })
		expect(readStored().session).toMatchObject({
			revision: "rev-b",
			access_token: "access-b",
			refresh_token: "refresh-b",
		})
	})

	it("does not delete a changed secret when an in-flight refresh fails with invalid_grant", async () => {
		storeSession({ expiresAt: Date.now() - 1000, revision: "rev-a", refresh_token: "refresh-a" })
		const pending = deferred<QwenSubscriptionTokens>()
		vi.mocked(client.refreshToken).mockReturnValue(pending.promise)
		const access = manager.getAccess().catch((error) => error)
		await vi.waitFor(() => expect(client.refreshToken).toHaveBeenCalled())
		storeSession({ revision: "rev-b", access_token: "access-b", refresh_token: "refresh-b" })
		pending.reject(new QwenSubscriptionOAuthError("invalid_grant", 400))
		expect(await access).toMatchObject({ code: "session_changed" })
		expect(readStored().session).toMatchObject({
			revision: "rev-b",
			access_token: "access-b",
			refresh_token: "refresh-b",
		})
	})

	it("supersedes sign-in attempts without committing late tokens", async () => {
		const firstPoll = deferred<QwenSubscriptionTokens>()
		vi.mocked(client.pollForToken)
			.mockReturnValueOnce(firstPoll.promise)
			.mockResolvedValueOnce({
				...tokens,
				access_token: "second-access",
				refresh_token: "second-refresh",
			})
		const first = manager.signIn(vi.fn()).catch((error) => error)
		await vi.waitFor(() => expect(client.pollForToken).toHaveBeenCalledTimes(1))
		await manager.signIn(vi.fn())
		firstPoll.resolve({ ...tokens, access_token: "late-access", refresh_token: "late-refresh" })
		expect(await first).toMatchObject({ name: "AbortError" })
		expect((await manager.getAccess()).token).toBe("second-access")
		const stored = readStored()
		expect(stored.session).toMatchObject({ access_token: "second-access", refresh_token: "second-refresh" })
		expect(stored.attempt).toBeUndefined()
	})

	it("rolls back a login commit if it is superseded while storing credentials", async () => {
		const originalStore = storage.store.getMockImplementation()
		expect(originalStore).toBeTypeOf("function")
		const gate = deferred<void>()
		let sawSessionStore = false
		storage.store.mockImplementation(async (key: string, value: string) => {
			const parsed = JSON.parse(value) as { session?: unknown }
			if (!sawSessionStore && parsed.session) {
				sawSessionStore = true
				await gate.promise
			}
			await originalStore?.(key, value)
		})
		const first = manager.signIn(vi.fn()).catch((error) => error)
		await vi.waitFor(() => expect(sawSessionStore).toBe(true))
		const second = manager.signIn(vi.fn()).catch((error) => error)
		manager.cancelSignIn()
		gate.resolve()
		const [firstError, secondError] = await Promise.all([first, second])
		expect(firstError).toMatchObject({ name: "AbortError" })
		expect(secondError).toMatchObject({ name: "AbortError" })
		expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)
	})

	it("logs out by cancelling work, deleting local state before bounded revocation, and ignoring revoke failure", async () => {
		storeSession({ expiresAt: Date.now() - 1000 })
		vi.mocked(client.refreshToken).mockImplementation(
			(_token: string, signal?: AbortSignal) =>
				new Promise<QwenSubscriptionTokens>((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), {
						once: true,
					})
				}),
		)
		const access = manager.getAccess().catch((error) => error)
		await vi.waitFor(() => expect(client.refreshToken).toHaveBeenCalled())
		vi.mocked(client.revokeToken).mockImplementation(async () => {
			expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)
		})
		await manager.signOut()
		expect(await access).toMatchObject({ code: "session_changed" })
		expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)
		expect(client.revokeToken).toHaveBeenCalledWith("refresh")

		storeSession()
		vi.mocked(client.revokeToken).mockRejectedValueOnce(new Error("revoke secret-token failed"))
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
		await manager.signOut()
		expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)
		expect(warn).toHaveBeenCalled()
		expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-token")
	})

	it("cancels a pending sign-in during logout without committing late tokens", async () => {
		const pending = deferred<QwenSubscriptionTokens>()
		vi.mocked(client.pollForToken).mockReturnValueOnce(pending.promise)
		const signIn = manager.signIn(vi.fn()).catch((error) => error)
		await vi.waitFor(() => expect(client.pollForToken).toHaveBeenCalledTimes(1))
		await manager.signOut()
		pending.resolve({ ...tokens, access_token: "late-access", refresh_token: "late-refresh" })
		expect(await signIn).toMatchObject({ name: "AbortError" })
		expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)
		expect(client.revokeToken).not.toHaveBeenCalled()
	})

	it("allows concurrent userinfo 401 retries to share one refresh", async () => {
		await manager.signIn(vi.fn())
		const access = await manager.getAccess()
		const refreshed = { ...tokens, access_token: "refreshed", refresh_token: "refreshed-refresh" }
		vi.mocked(client.refreshToken).mockResolvedValue(refreshed)
		const info = { sub: "user-1", name: "Name", email: "user@example.com", member_type: "plus" }
		vi.mocked(client.getUserInfo).mockImplementation(async (token: string) => {
			if (token === "access") throw new QwenSubscriptionOAuthError("invalid_token", 401)
			return info
		})
		const [first, second] = await Promise.all([manager.getUserInfo(access), manager.getUserInfo(access)])
		expect(first).toEqual(info)
		expect(second).toEqual(info)
		expect(client.refreshToken).toHaveBeenCalledTimes(1)
		expect(client.getUserInfo).toHaveBeenCalledWith("refreshed", expect.any(AbortSignal))
	})

	it("rejects malformed or foreign stored credentials safely and lets explicit logout clear them", async () => {
		secrets.set(QWEN_SUBSCRIPTION_CREDENTIALS_KEY, '{"session":{"refresh_token":"secret-refresh-token"')
		const malformed = await manager.isAuthenticated().catch((error) => error)
		expect(malformed).toMatchObject({ code: "credentials_error" })
		expect(malformed.message).not.toContain("secret-refresh-token")
		await manager.signOut()
		expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)

		storeSession({ clientId: "another-client" })
		const foreign = await manager.isAuthenticated().catch((error) => error)
		expect(foreign).toMatchObject({ code: "credentials_error" })
		expect(foreign.message).not.toContain("access")
		await manager.signIn(vi.fn())
		expect((await manager.getAccess()).token).toBe("access")
	})

	it("notifies listeners when the stored session revision changes externally", async () => {
		const listener = vi.fn()
		const unsubscribe = subscribeQwenSubscriptionSessionInvalidation(listener)
		storeSession({ revision: "rev-external" })
		await manager.getSessionRevision()
		expect(listener).toHaveBeenLastCalledWith("rev-external")
		secrets.delete(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)
		await manager.getSessionRevision()
		expect(listener).toHaveBeenLastCalledWith(undefined)
		unsubscribe()
	})
})
