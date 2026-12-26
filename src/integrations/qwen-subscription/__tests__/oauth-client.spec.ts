// kilocode_change - new file
import { QwenSubscriptionOAuthClient, QwenSubscriptionOAuthError, retryAfterMs } from "../oauth-client"
import { getAuthorizationUrl } from "../oauth-config"

const device = {
	device_code: "private-device-code",
	user_code: "TEST-CODE",
	verification_uri: "https://chat.qwen.ai/authorize",
	verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=TEST-CODE",
	expires_in: 600,
	interval: 5,
	expiresAt: Date.now() + 600_000,
}
const tokens = {
	access_token: "new-access",
	refresh_token: "new-refresh",
	token_type: "Bearer" as const,
	scope: "model:invoke profile:read",
	expires_in: 3600,
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	})
}

function oauthError(error: string, description?: string): Response {
	return jsonResponse({ error, error_description: description }, 400)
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

describe("Qwen subscription Device Flow", () => {
	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	it("requests device code using the membership OAuth endpoint", async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			jsonResponse({
				device_code: "private",
				user_code: "TEST-CODE",
				verification_uri: "https://chat.qwen.ai/authorize",
				verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=TEST-CODE",
				expires_in: 600,
				interval: 5,
			}),
		)
		vi.stubGlobal("fetch", fetchMock)
		const device = await new QwenSubscriptionOAuthClient().requestDeviceAuthorization()
		expect(device.user_code).toBe("TEST-CODE")
		expect(fetchMock).toHaveBeenCalledWith(
			"https://auth.qwen.ai/api/oauth/device/code",
			expect.objectContaining({
				method: "POST",
				redirect: "error",
				body: "client_id=qwen-code-cli&scope=model%3Ainvoke+profile%3Aread",
			}),
		)
	})

	it("builds the trusted browser authorization URL with an encoded user code", () => {
		expect(getAuthorizationUrl("ABCD-EFGH")).toBe(
			"https://chat.qwen.ai/authorize?user_code=ABCD-EFGH&client=plugin&entry=qwen_code&paywallScene=plugin",
		)
		expect(getAuthorizationUrl("A B&x=1")).toBe(
			"https://chat.qwen.ai/authorize?user_code=A+B%26x%3D1&client=plugin&entry=qwen_code&paywallScene=plugin",
		)
	})

	it("rejects insecure device authorization responses and malformed tokens", async () => {
		const insecureFetch = vi.fn().mockResolvedValue(
			jsonResponse({
				...device,
				verification_uri: "http://chat.qwen.ai/authorize",
				verification_uri_complete: "http://chat.qwen.ai/authorize?user_code=TEST-CODE",
			}),
		)
		vi.stubGlobal("fetch", insecureFetch)
		await expect(new QwenSubscriptionOAuthClient().requestDeviceAuthorization()).rejects.toMatchObject({
			code: "invalid_response",
			stage: "device",
		})
		expect(insecureFetch).toHaveBeenCalledTimes(1)

		const malformedFetch = vi
			.fn()
			.mockResolvedValue(
				jsonResponse({ access_token: "access", token_type: "Bearer", expires_in: 3600, scope: "model:invoke" }),
			)
		vi.stubGlobal("fetch", malformedFetch)
		await expect(new QwenSubscriptionOAuthClient().refreshToken("refresh")).rejects.toMatchObject({
			code: "invalid_response",
			stage: "refresh",
		})
	})

	it("uses HTTPS bearer endpoints with redirects refused and does not leak server error descriptions", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse(tokens))
			.mockResolvedValueOnce(
				jsonResponse({ sub: "user-1", name: "Name", email: "user@example.com", member_type: "plus" }),
			)
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
		vi.stubGlobal("fetch", fetchMock)
		const client = new QwenSubscriptionOAuthClient()
		await client.refreshToken("refresh-secret")
		await client.getUserInfo("access-secret")
		await client.revokeToken("refresh-secret")
		expect(fetchMock).toHaveBeenNthCalledWith(
			1,
			"https://auth.qwen.ai/api/oauth/token",
			expect.objectContaining({
				method: "POST",
				redirect: "error",
				body: "grant_type=refresh_token&client_id=qwen-code-cli&refresh_token=refresh-secret",
			}),
		)
		expect(fetchMock).toHaveBeenNthCalledWith(
			2,
			"https://auth.qwen.ai/api/oauth/userinfo",
			expect.objectContaining({
				method: "GET",
				redirect: "error",
				headers: expect.objectContaining({ Authorization: "Bearer access-secret" }),
			}),
		)
		expect(fetchMock).toHaveBeenNthCalledWith(
			3,
			"https://auth.qwen.ai/api/oauth/revoke",
			expect.objectContaining({
				method: "POST",
				redirect: "error",
				body: "client_id=qwen-code-cli&token=refresh-secret&token_type_hint=refresh_token",
			}),
		)

		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(oauthError("access_denied", "server leaked secret-token")))
		const error = await client.getUserInfo("access-secret").catch((caught) => caught)
		expect(error).toBeInstanceOf(QwenSubscriptionOAuthError)
		expect(error).toMatchObject({ code: "access_denied", status: 400, stage: "userinfo" })
		expect(error.message).not.toContain("secret-token")
		expect(error.description).not.toContain("secret-token")

		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(oauthError("<script>secret-token</script>", "secret-token")))
		const unsafe = await client.getUserInfo("access-secret").catch((caught) => caught)
		expect(unsafe).toMatchObject({ code: "invalid_response", status: 400 })
		expect(unsafe.message).not.toContain("secret-token")
	})

	it("treats redirect failures as refused responses rather than transient network errors", async () => {
		const redirectError = Object.assign(new TypeError("fetch failed"), {
			cause: new Error("unexpected redirect"),
		})
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(redirectError))
		await expect(new QwenSubscriptionOAuthClient().refreshToken("refresh")).rejects.toMatchObject({
			code: "invalid_response",
			stage: "refresh",
		})

		vi.stubGlobal("fetch", vi.fn().mockRejectedValue(redirectError))
		await expect(
			new QwenSubscriptionOAuthClient().pollForToken({
				...device,
				interval: 0.001,
				expiresAt: Date.now() + 1000,
			}),
		).rejects.toMatchObject({ code: "invalid_response" })
	})

	it("allows missing optional userinfo fields, including plan metadata", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ sub: "user-1" })))
		const info = await new QwenSubscriptionOAuthClient().getUserInfo("token")
		expect(info).toEqual({ sub: "user-1", name: "", email: "", member_type: "" })

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(jsonResponse({ sub: "user-2", name: null, email: null, member_type: null })),
		)
		const info2 = await new QwenSubscriptionOAuthClient().getUserInfo("token")
		expect(info2).toEqual({ sub: "user-2", name: "", email: "", member_type: "" })
	})

	it("does not poll an expired device code", async () => {
		const fetchMock = vi.fn()
		vi.stubGlobal("fetch", fetchMock)
		await expect(
			new QwenSubscriptionOAuthClient().pollForToken({
				device_code: "private",
				user_code: "TEST-CODE",
				verification_uri: "https://chat.qwen.ai/authorize",
				verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=TEST-CODE",
				expires_in: 600,
				interval: 5,
				expiresAt: Date.now() - 1,
			}),
		).rejects.toMatchObject({ code: "expired_token" })
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it("polls using pending and slow_down server timing until approval", async () => {
		vi.useFakeTimers()
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(oauthError("authorization_pending"))
			.mockResolvedValueOnce(oauthError("slow_down"))
			.mockResolvedValueOnce(jsonResponse(tokens))
		vi.stubGlobal("fetch", fetchMock)
		const promise = new QwenSubscriptionOAuthClient().pollForToken({
			...device,
			interval: 1,
			expiresAt: Date.now() + 60_000,
		})
		expect(fetchMock).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1000)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1000)
		expect(fetchMock).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(5999)
		expect(fetchMock).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(1)
		expect(fetchMock).toHaveBeenCalledTimes(3)
		await expect(promise).resolves.toMatchObject({ access_token: "new-access", refresh_token: "new-refresh" })
	})

	it("backs off transient 429, 5xx and network failures with Retry-After", async () => {
		vi.useFakeTimers()
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ error: "rate_limited" }, 429, { "Retry-After": "2" }))
			.mockResolvedValueOnce(jsonResponse({ error: "server_error" }, 503, { "Retry-After": "0.5" }))
			.mockRejectedValueOnce(new TypeError("network failure with secret-token"))
			.mockResolvedValueOnce(jsonResponse(tokens))
		vi.stubGlobal("fetch", fetchMock)
		const promise = new QwenSubscriptionOAuthClient().pollForToken({
			...device,
			interval: 1,
			expiresAt: Date.now() + 60_000,
		})
		await vi.advanceTimersByTimeAsync(1000)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1999)
		expect(fetchMock).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1)
		expect(fetchMock).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(4000)
		expect(fetchMock).toHaveBeenCalledTimes(3)
		await vi.advanceTimersByTimeAsync(8000)
		expect(fetchMock).toHaveBeenCalledTimes(4)
		await expect(promise).resolves.toMatchObject({ access_token: "new-access" })
	})

	it.each(["access_denied", "expired_token"])("stops polling on %s", async (code) => {
		vi.useFakeTimers()
		const fetchMock = vi.fn().mockResolvedValue(oauthError(code, "server secret-token"))
		vi.stubGlobal("fetch", fetchMock)
		const promise = new QwenSubscriptionOAuthClient().pollForToken({
			...device,
			interval: 1,
			expiresAt: Date.now() + 60_000,
		})
		const seen = promise.catch((error) => error)
		await vi.advanceTimersByTimeAsync(1000)
		const error = await seen
		expect(error).toMatchObject({ code, status: 400 })
		expect(error.message).not.toContain("secret-token")
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("bounds waiting by the authorization deadline", async () => {
		vi.useFakeTimers()
		const fetchMock = vi.fn()
		vi.stubGlobal("fetch", fetchMock)
		const promise = new QwenSubscriptionOAuthClient().pollForToken({
			...device,
			interval: 5,
			expiresAt: Date.now() + 1500,
		})
		const seen = promise.catch((error) => error)
		await vi.advanceTimersByTimeAsync(1499)
		expect(fetchMock).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		await expect(seen).resolves.toMatchObject({ code: "expired_token" })
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it("enforces the deadline while a token request is hanging", async () => {
		let aborted = false
		const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
			return new Promise<Response>((_resolve, reject) => {
				const onAbort = () => {
					aborted = true
					reject((init?.signal as AbortSignal).reason ?? new Error("aborted"))
				}
				if (init?.signal?.aborted) onAbort()
				else init?.signal?.addEventListener("abort", onAbort, { once: true })
			})
		})
		vi.stubGlobal("fetch", fetchMock)
		const error = await new QwenSubscriptionOAuthClient()
			.pollForToken({
				...device,
				interval: 0.001,
				expiresAt: Date.now() + 60,
			})
			.catch((caught) => caught)
		expect(error).toMatchObject({ code: "expired_token" })
		expect(aborted).toBe(true)
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it("supports cancellation while waiting and while a request is in flight", async () => {
		const delayedFetch = vi.fn()
		vi.stubGlobal("fetch", delayedFetch)
		const waitController = new AbortController()
		const waiting = new QwenSubscriptionOAuthClient().pollForToken(
			{ ...device, interval: 30, expiresAt: Date.now() + 600_000 },
			waitController.signal,
		)
		await Promise.resolve()
		waitController.abort()
		await expect(waiting).rejects.toMatchObject({ name: "AbortError" })
		expect(delayedFetch).not.toHaveBeenCalled()

		const controller = new AbortController()
		const requestStarted = deferred<void>()
		const requestFetch = vi.fn((_url: string, init?: RequestInit) => {
			requestStarted.resolve()
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener(
					"abort",
					() => reject((init.signal as AbortSignal).reason ?? new Error("aborted")),
					{ once: true },
				)
			})
		})
		vi.stubGlobal("fetch", requestFetch)
		const inFlight = new QwenSubscriptionOAuthClient().pollForToken(
			{ ...device, interval: 0.001, expiresAt: Date.now() + 10_000 },
			controller.signal,
		)
		await requestStarted.promise
		controller.abort()
		await expect(inFlight).rejects.toMatchObject({ name: "AbortError" })
	})

	it("parses Retry-After seconds and dates safely", () => {
		expect(retryAfterMs(null)).toBeUndefined()
		expect(retryAfterMs("2")).toBe(2000)
		expect(retryAfterMs("not-a-date")).toBeUndefined()
		const date = new Date(Date.now() + 2000).toUTCString()
		const parsed = retryAfterMs(date)
		expect(parsed).toBeGreaterThanOrEqual(0)
		expect(parsed).toBeLessThanOrEqual(3000)
	})
})
