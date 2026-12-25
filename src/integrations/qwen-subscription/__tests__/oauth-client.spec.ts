// kilocode_change - new file
import { QwenSubscriptionOAuthClient } from "../oauth-client"

describe("Qwen subscription Device Flow", () => {
	afterEach(() => vi.unstubAllGlobals())
	it("requests device code using the membership OAuth endpoint", async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
			device_code: "private", user_code: "TEST-CODE",
			verification_uri: "https://chat.qwen.ai/authorize", verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=TEST-CODE",
			expires_in: 600, interval: 5,
		})))
		vi.stubGlobal("fetch", fetchMock)
		const device = await new QwenSubscriptionOAuthClient().requestDeviceAuthorization()
		expect(device.user_code).toBe("TEST-CODE")
		expect(fetchMock).toHaveBeenCalledWith("https://auth.qwen.ai/api/oauth/device/code", expect.objectContaining({
			method: "POST", redirect: "error", body: "client_id=qwen-code-cli&scope=model%3Ainvoke+profile%3Aread",
		}))
	})
	it("does not poll an expired device code", async () => {
		const fetchMock = vi.fn()
		vi.stubGlobal("fetch", fetchMock)
		await expect(new QwenSubscriptionOAuthClient().pollForToken({
			device_code: "private", user_code: "TEST-CODE", verification_uri: "https://chat.qwen.ai/authorize",
			verification_uri_complete: "https://chat.qwen.ai/authorize?user_code=TEST-CODE", expires_in: 600,
			interval: 5, expiresAt: Date.now()-1,
		})).rejects.toMatchObject({ code: "expired_token" })
		expect(fetchMock).not.toHaveBeenCalled()
	})
})
