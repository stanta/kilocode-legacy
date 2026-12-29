// kilocode_change - new file
// OAuth contract based on QwenLM/qwen-code v1.0.0-preview.
// Use a Qwen-authorized client registration before distributing the integration.
export const QWEN_SUBSCRIPTION_BASE_URL = "https://api.qwen.ai/compatible-mode/v1"

export function getQwenOAuthConfig() {
	return {
		baseUrl: "https://auth.qwen.ai",
		clientId: "qwen-code-cli",
		webOrigin: "https://chat.qwen.ai",
	}
}

export function getAuthorizationUrl(userCode: string): string {
	const url = new URL("/authorize", getQwenOAuthConfig().webOrigin)
	url.searchParams.set("user_code", userCode)
	url.searchParams.set("client", "plugin")
	url.searchParams.set("entry", "qwen_code")
	url.searchParams.set("paywallScene", "plugin")
	return url.toString()
}

export const QWEN_PLANS_URL = "https://chat.qwen.ai/?memberPlan=qwen_code&entry=qwen_code&paywallScene=plugin"
