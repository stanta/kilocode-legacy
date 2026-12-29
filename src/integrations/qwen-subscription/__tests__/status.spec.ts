// kilocode_change - new file
import { getCachedQwenSubscriptionModels, clearQwenSubscriptionModels } from "../models"
import { qwenSubscriptionOAuthManager } from "../oauth"
import { QwenSubscriptionOAuthError } from "../oauth-client"
import { qwenGatewayError } from "../gateway-error"
import { describeQwenError, getQwenSubscriptionStatus } from "../status"

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	})
}

describe("Qwen subscription status", () => {
	let fetchMock: ReturnType<typeof vi.fn>

	beforeEach(() => {
		clearQwenSubscriptionModels()
		vi.spyOn(qwenSubscriptionOAuthManager, "isAuthenticated").mockResolvedValue(true)
		vi.spyOn(qwenSubscriptionOAuthManager, "getAccess").mockResolvedValue({
			token: "access",
			revision: "rev-1",
		})
		vi.spyOn(qwenSubscriptionOAuthManager, "assertCurrent").mockResolvedValue(undefined)
		vi.spyOn(qwenSubscriptionOAuthManager, "getUserInfo").mockResolvedValue({
			sub: "user-1",
			name: "Name",
			email: "user@example.com",
			member_type: "plus",
		})
		fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [{ id: "qwen3.8-max" }] }))
		vi.stubGlobal("fetch", fetchMock)
	})

	afterEach(() => {
		clearQwenSubscriptionModels()
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	it("returns a ready account with server catalog models and normalized metadata", async () => {
		vi.mocked(qwenSubscriptionOAuthManager.getUserInfo).mockResolvedValueOnce({
			sub: "user-1",
			name: "Name",
			email: " user@example.com ",
			member_type: " PLUS ",
		})
		const status = await getQwenSubscriptionStatus()
		expect(status).toMatchObject({
			connected: true,
			phase: "ready",
			email: "user@example.com",
			plan: "plus",
		})
		expect(Object.keys(status.models ?? {})).toEqual(["qwen3.8-max"])
		expect(getCachedQwenSubscriptionModels()["qwen3.8-max"]).toBeDefined()
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("marks cached models stale when the catalog is temporarily unavailable", async () => {
		await getQwenSubscriptionStatus()
		fetchMock.mockResolvedValueOnce(jsonResponse({}, 503))
		const result = await getQwenSubscriptionStatus()
		expect(result).toMatchObject({ connected: true, phase: "ready", catalogStale: true })
		expect(Object.keys(result.models ?? {})).toEqual(["qwen3.8-max"])
	})

	it("distinguishes a missing plan from a temporary error", async () => {
		vi.mocked(qwenSubscriptionOAuthManager.getUserInfo).mockResolvedValueOnce({
			sub: "user-1",
			name: "Name",
			email: "user@example.com",
			member_type: "",
		})
		const missing = await getQwenSubscriptionStatus()
		expect(missing).toMatchObject({ connected: true, phase: "purchase", email: "user@example.com" })
		expect(missing.plan).toBeUndefined()
		expect(fetchMock).not.toHaveBeenCalled()

		vi.mocked(qwenSubscriptionOAuthManager.getUserInfo).mockResolvedValueOnce({
			sub: "user-1",
			name: "Name",
			email: "user@example.com",
			member_type: "free",
		})
		const free = await getQwenSubscriptionStatus()
		expect(free).toMatchObject({ connected: true, phase: "purchase", plan: "free" })
		expect(fetchMock).not.toHaveBeenCalled()

		vi.mocked(qwenSubscriptionOAuthManager.getUserInfo).mockRejectedValueOnce(
			new QwenSubscriptionOAuthError("server_error", 503),
		)
		const temporary = await getQwenSubscriptionStatus()
		expect(temporary).toMatchObject({
			connected: true,
			phase: "error",
			error: "Qwen service is temporarily unavailable. Check your connection and try again.",
		})
		expect(temporary.error).not.toContain("subscription required")
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it("retains same-session cached models on temporary status errors", async () => {
		const ready = await getQwenSubscriptionStatus()
		expect(ready.phase).toBe("ready")
		const cached = getCachedQwenSubscriptionModels()
		vi.mocked(qwenSubscriptionOAuthManager.getUserInfo).mockRejectedValueOnce(
			new QwenSubscriptionOAuthError("rate_limited", 429),
		)
		const status = await getQwenSubscriptionStatus()
		expect(status).toMatchObject({
			connected: true,
			phase: "error",
			error: "Qwen rate limit reached. Try again later.",
		})
		expect(getCachedQwenSubscriptionModels()).toEqual(cached)
	})

	it("clears the catalog and reports auth loss when the session disappears", async () => {
		await getQwenSubscriptionStatus()
		expect(getCachedQwenSubscriptionModels()).not.toEqual({})
		vi.mocked(qwenSubscriptionOAuthManager.isAuthenticated).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
		vi.mocked(qwenSubscriptionOAuthManager.getAccess).mockRejectedValueOnce(
			new QwenSubscriptionOAuthError("invalid_grant", 400),
		)
		const status = await getQwenSubscriptionStatus()
		expect(status).toMatchObject({
			connected: false,
			phase: "error",
			error: "Qwen authorization expired. Sign in again.",
		})
		expect(getCachedQwenSubscriptionModels()).toEqual({})
	})

	it("returns safe, distinct error descriptions", () => {
		const quota = qwenGatewayError(402, {
			error: { code: "insufficient_quota", quota: { reset_at: 1798185600 }, request_id: "req-123" },
		})
		expect(describeQwenError(quota)).toContain("2026-12-25")
		expect(describeQwenError(quota)).toContain("req-123")
		expect(describeQwenError(qwenGatewayError(403, { error: { message: "private token" } }))).toBe(
			"Qwen denied access. Check your account and subscription.",
		)
		expect(describeQwenError(new QwenSubscriptionOAuthError("rate_limited", 429))).toBe(
			"Qwen rate limit reached. Try again later.",
		)
		expect(describeQwenError(new QwenSubscriptionOAuthError("invalid_grant", 400))).toBe(
			"Qwen authorization expired. Sign in again.",
		)
		expect(describeQwenError(new QwenSubscriptionOAuthError("network_error"))).toContain("temporarily unavailable")
		expect(describeQwenError(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(
			"Qwen sign-in cancelled.",
		)
		expect(describeQwenError(new Error("private secret token"))).toBe(
			"Qwen request failed. Check your connection or sign in again.",
		)
	})
})
