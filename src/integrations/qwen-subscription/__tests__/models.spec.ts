// kilocode_change - new file
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ExtensionContext } from "vscode"
import {
	clearQwenSubscriptionModels,
	getCachedQwenSubscriptionModels,
	getQwenSubscriptionModels,
	parseQwenSubscriptionModels,
} from "../models"
import { qwenSubscriptionOAuthManager, QWEN_SUBSCRIPTION_CREDENTIALS_KEY } from "../oauth"
import { QwenSubscriptionOAuthClient, QwenSubscriptionOAuthError } from "../oauth-client"
import { getQwenOAuthConfig } from "../oauth-config"

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	})
}

function createStorage(store: Map<string, string>) {
	return {
		get: async (key: string) => store.get(key),
		store: async (key: string, value: string) => {
			store.set(key, value)
		},
		delete: async (key: string) => {
			store.delete(key)
		},
	}
}

describe("Qwen subscription models", () => {
	it("only exposes models returned by the gateway and respects metadata", () => {
		const models = parseQwenSubscriptionModels({
			data: [
				{ id: "qwen3.8-max", context_window_tokens: 64000, input_modalities: ["text"] },
				{ id: "future-model" },
			],
		})
		expect(Object.keys(models)).toEqual(["qwen3.8-max", "future-model"])
		expect(models["qwen3.8-max"]).toMatchObject({ contextWindow: 64000, supportsImages: false })
		expect(models["future-model"].supportsNativeTools).toBe(false)
	})

	it("falls back safely for invalid or missing optional metadata", () => {
		const models = parseQwenSubscriptionModels({
			data: [
				{ id: "qwen3.8-max", context_window_tokens: -1, input_modalities: "text" },
				{ id: "unknown-model", context_window_tokens: 10_000_001, input_modalities: [123] },
				{ id: " qwen4-max ", context_window_tokens: 64000, input_modalities: ["IMAGE"] },
			],
		})
		expect(models["qwen3.8-max"]).toMatchObject({ contextWindow: 1_000_000, supportsImages: true })
		expect(models["unknown-model"]).toMatchObject({
			contextWindow: 128_000,
			supportsImages: false,
			supportsNativeTools: false,
		})
		expect(models["qwen4-max"]).toMatchObject({ contextWindow: 64000, supportsImages: true })
	})

	it("rejects malformed or oversized model identifiers", () => {
		expect(() => parseQwenSubscriptionModels({ data: [{ id: "" }] })).toThrow()
		expect(() => parseQwenSubscriptionModels({ data: [{ id: "__proto__" }] })).toThrow()
		expect(() => parseQwenSubscriptionModels({ data: [{ id: "/leading-slash" }] })).toThrow()
		expect(() => parseQwenSubscriptionModels({ data: [{ id: "x".repeat(129) }] })).toThrow()
		expect(() =>
			parseQwenSubscriptionModels({ data: Array.from({ length: 1001 }, (_, index) => ({ id: `m-${index}` })) }),
		).toThrow()
	})

	describe("session-bound catalog fetching", () => {
		let directory: string
		let secrets: Map<string, string>
		let client: QwenSubscriptionOAuthClient
		const config = getQwenOAuthConfig()
		const tokens = {
			access_token: "access",
			refresh_token: "refresh",
			token_type: "Bearer" as const,
			scope: "model:invoke profile:read",
			expires_in: 3600,
		}

		const storeSession = (overrides: Record<string, unknown> = {}) => {
			secrets.set(
				QWEN_SUBSCRIPTION_CREDENTIALS_KEY,
				JSON.stringify({
					session: {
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
					},
				}),
			)
		}

		beforeEach(async () => {
			directory = await mkdtemp(path.join(tmpdir(), "qwen-subscription-models-"))
			secrets = new Map()
			storeSession()
			const storage = createStorage(secrets)
			clearQwenSubscriptionModels()
			qwenSubscriptionOAuthManager.initialize({
				globalStorageUri: { fsPath: directory },
				secrets: storage,
			} as unknown as ExtensionContext)
			client = (qwenSubscriptionOAuthManager as unknown as { client: QwenSubscriptionOAuthClient }).client
			vi.spyOn(client, "refreshToken").mockResolvedValue({
				...tokens,
				access_token: "rotated-access",
				refresh_token: "rotated-refresh",
			})
			vi.spyOn(client, "revokeToken").mockResolvedValue(undefined)
		})

		afterEach(async () => {
			clearQwenSubscriptionModels()
			vi.unstubAllGlobals()
			vi.restoreAllMocks()
			await rm(directory, { recursive: true, force: true })
		})

		it("uses the trusted gateway endpoint, returns only server IDs, and caches per session", async () => {
			const fetchMock = vi.fn().mockResolvedValue(
				jsonResponse({
					data: [
						{ id: "qwen3.8-max", context_window_tokens: 64000, input_modalities: ["text"] },
						{ id: "future-model" },
					],
				}),
			)
			vi.stubGlobal("fetch", fetchMock)
			const { access, models } = await getQwenSubscriptionModels()
			expect(access).toEqual({ token: "access", revision: "rev-1" })
			expect(Object.keys(models)).toEqual(["qwen3.8-max", "future-model"])
			expect(fetchMock).toHaveBeenCalledWith(
				"https://api.qwen.ai/compatible-mode/v1/models",
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: "Bearer access" }),
					redirect: "error",
				}),
			)
			expect(getCachedQwenSubscriptionModels()).toEqual(models)
			const cached = await getQwenSubscriptionModels()
			expect(cached.models).toEqual(models)
			expect(fetchMock).toHaveBeenCalledTimes(1)
		})

		it("retries one 401 with a refreshed token", async () => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(jsonResponse({ error: { code: "invalid_token" } }, 401))
				.mockResolvedValueOnce(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
			vi.stubGlobal("fetch", fetchMock)
			const { models } = await getQwenSubscriptionModels(true)
			expect(models["qwen3.8-max"]).toBeDefined()
			expect(vi.mocked(client.refreshToken)).toHaveBeenCalledTimes(1)
			expect(fetchMock).toHaveBeenNthCalledWith(
				2,
				"https://api.qwen.ai/compatible-mode/v1/models",
				expect.objectContaining({
					headers: expect.objectContaining({ Authorization: "Bearer rotated-access" }),
				}),
			)
		})

		it("serves stale same-session data only for transient failures", async () => {
			const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
			vi.stubGlobal("fetch", fetchMock)
			const initial = await getQwenSubscriptionModels(true)
			fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: "invalid_token" } }, 401))
			vi.mocked(client.refreshToken).mockRejectedValueOnce(new QwenSubscriptionOAuthError("server_error", 500))
			expect((await getQwenSubscriptionModels(true)).models).toEqual(initial.models)
			fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: "server_error" } }, 500))
			expect((await getQwenSubscriptionModels(true)).models).toEqual(initial.models)
			fetchMock.mockRejectedValueOnce(new TypeError("network failure secret-token"))
			expect((await getQwenSubscriptionModels(true)).models).toEqual(initial.models)
			fetchMock.mockResolvedValueOnce(
				jsonResponse({ error: { code: "rate_limited" } }, 429, { "Retry-After": "1" }),
			)
			expect((await getQwenSubscriptionModels(true)).models).toEqual(initial.models)
			expect(getCachedQwenSubscriptionModels()).toEqual(initial.models)

			fetchMock.mockResolvedValueOnce(
				jsonResponse({ error: { code: "forbidden", message: "secret-token" } }, 403),
			)
			const error = await getQwenSubscriptionModels(true).catch((caught) => caught)
			expect(error).toMatchObject({ status: 403 })
			expect(error.message).not.toContain("secret-token")
			expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(true)
		})

		it("never serves stale data after auth loss, logout, or account switch", async () => {
			const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
			vi.stubGlobal("fetch", fetchMock)
			const initial = await getQwenSubscriptionModels(true)
			expect(getCachedQwenSubscriptionModels()).toEqual(initial.models)

			fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: "invalid_token" } }, 401))
			vi.mocked(client.refreshToken).mockRejectedValueOnce(new QwenSubscriptionOAuthError("invalid_grant", 400))
			await expect(getQwenSubscriptionModels(true)).rejects.toMatchObject({ code: "invalid_grant" })
			expect(getCachedQwenSubscriptionModels()).toEqual({})
			expect(secrets.has(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)).toBe(false)

			storeSession()
			fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
			await getQwenSubscriptionModels(true)
			expect(getCachedQwenSubscriptionModels()).not.toEqual({})
			await qwenSubscriptionOAuthManager.signOut()
			expect(vi.mocked(client.revokeToken)).toHaveBeenCalledWith("refresh")
			expect(getCachedQwenSubscriptionModels()).toEqual({})

			storeSession({ revision: "rev-2", access_token: "access-b", refresh_token: "refresh-b" })
			fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
			await getQwenSubscriptionModels(true)
			expect(getCachedQwenSubscriptionModels()["qwen3.8-max"]).toBeDefined()
			storeSession({ revision: "rev-3", access_token: "access-c", refresh_token: "refresh-c" })
			fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: "server_error" } }, 500))
			await expect(getQwenSubscriptionModels(true)).rejects.toMatchObject({ status: 500 })
			expect(getCachedQwenSubscriptionModels()).toEqual({})
		})

		it("returns safe errors for malformed catalogs and network failures", async () => {
			const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ data: [{ id: "" }] }))
			vi.stubGlobal("fetch", fetchMock)
			await expect(getQwenSubscriptionModels(true)).rejects.toMatchObject({ code: "invalid_catalog" })

			fetchMock.mockResolvedValueOnce(new Response("<html>secret-token</html>", { status: 200 }))
			const invalidJson = await getQwenSubscriptionModels(true).catch((caught) => caught)
			expect(invalidJson).toMatchObject({ code: "invalid_response" })
			expect(invalidJson.message).not.toContain("secret-token")

			fetchMock.mockRejectedValueOnce(new TypeError("network failure secret-token"))
			const network = await getQwenSubscriptionModels(true).catch((caught) => caught)
			expect(network).toMatchObject({ code: "network_error" })
			expect(network.message).not.toContain("secret-token")
		})

		it("clears stale data when the server returns an empty catalog", async () => {
			const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
			vi.stubGlobal("fetch", fetchMock)
			await getQwenSubscriptionModels(true)
			expect(getCachedQwenSubscriptionModels()).not.toEqual({})
			fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }))
			await expect(getQwenSubscriptionModels(true)).rejects.toThrow("No Qwen subscription models available")
			expect(getCachedQwenSubscriptionModels()).toEqual({})
		})
	})
})
