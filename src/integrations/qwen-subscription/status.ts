// kilocode_change - new file
import type { QwenSubscriptionStatus } from "@roo-code/types"
import { qwenSubscriptionOAuthManager } from "./oauth"
import { clearQwenSubscriptionModels, getQwenSubscriptionModels } from "./models"
import { isQwenSubscriptionAuthError, QwenSubscriptionOAuthError } from "./oauth-client"

export function describeQwenError(error: unknown): string {
	if (error instanceof QwenSubscriptionOAuthError) {
		if (error.status === 402) return error.description ?? "Qwen subscription quota exhausted. Check your Qwen plan."
		if (error.status === 403) return "Qwen denied access. Check your account and subscription."
		if (error.status === 429) return "Qwen rate limit reached. Try again later."
		if (
			error.status === 401 ||
			error.code === "invalid_grant" ||
			error.code === "session_changed" ||
			error.code === "not_authenticated"
		) {
			return "Qwen authorization expired. Sign in again."
		}
		if (error.code === "expired_token") return "Qwen sign-in code expired. Try again."
		if (error.code === "access_denied") return "Qwen sign-in was denied."
		if (error.code === "credentials_error") return "Saved Qwen credentials are invalid. Sign out and sign in again."
		if (
			error.code === "network_error" ||
			error.code === "request_timeout" ||
			(error.status !== undefined && error.status >= 500)
		) {
			return "Qwen service is temporarily unavailable. Check your connection and try again."
		}
		return `Qwen authorization: ${error.code}`
	}
	if (error instanceof Error && error.name === "AbortError") return "Qwen sign-in cancelled."
	return "Qwen request failed. Check your connection or sign in again."
}

export async function getQwenSubscriptionStatus(): Promise<QwenSubscriptionStatus> {
	let connected = false
	try {
		connected = await qwenSubscriptionOAuthManager.isAuthenticated()
		if (!connected) {
			clearQwenSubscriptionModels()
			return { connected, phase: "idle" }
		}
		const access = await qwenSubscriptionOAuthManager.getAccess()
		const info = await qwenSubscriptionOAuthManager.getUserInfo(access)
		const plan = info.member_type.trim().toLowerCase()
		const email = info.email.trim()
		const account = {
			connected,
			...(email ? { email } : {}),
			...(plan ? { plan } : {}),
		}
		if (plan !== "plus" && plan !== "pro") {
			clearQwenSubscriptionModels()
			return { ...account, phase: "purchase" }
		}
		const { models, stale } = await getQwenSubscriptionModels(true, access)
		return { ...account, phase: "ready", models, ...(stale ? { catalogStale: true } : {}) }
	} catch (error) {
		connected = await qwenSubscriptionOAuthManager.isAuthenticated().catch(() => false)
		if (!connected || isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
		return { connected, phase: "error", error: describeQwenError(error) }
	}
}
