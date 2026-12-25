// kilocode_change - new file
import type { QwenSubscriptionStatus } from "@roo-code/types"
import { qwenSubscriptionOAuthManager } from "./oauth"
import { clearQwenSubscriptionModels, getQwenSubscriptionModels } from "./models"
import { QwenSubscriptionOAuthError } from "./oauth-client"

export function describeQwenError(error: unknown): string {
	if (error instanceof QwenSubscriptionOAuthError) {
		if (error.status === 402) return error.description ?? "Qwen subscription quota exhausted. Check your Qwen plan."
		if (error.status === 403) return "Qwen denied access. Check your account and subscription."
		if (error.status === 429) return "Qwen rate limit reached. Try again later."
		return `Qwen authorization: ${error.code}`
	}
	if (error instanceof Error && error.name === "AbortError") return "Qwen sign-in cancelled."
	return "Qwen request failed. Check your connection or sign in again."
}

export async function getQwenSubscriptionStatus(): Promise<QwenSubscriptionStatus> {
	let connected = false
	try {
		connected = await qwenSubscriptionOAuthManager.isAuthenticated()
		if (!connected) { clearQwenSubscriptionModels(); return { connected, phase: "idle" } }
		const access = await qwenSubscriptionOAuthManager.getAccess()
		const info = await qwenSubscriptionOAuthManager.getUserInfo(access)
		const plan = info.member_type.toLowerCase()
		const account = { connected, email: info.email, plan }
		if (plan !== "plus" && plan !== "pro") {
			clearQwenSubscriptionModels()
			return { ...account, phase: "purchase" }
		}
		const { models } = await getQwenSubscriptionModels(true, access)
		return { ...account, phase: "ready", models }
	} catch (error) {
		connected = await qwenSubscriptionOAuthManager.isAuthenticated().catch(() => false)
		if (!connected) clearQwenSubscriptionModels()
		return { connected, phase: "error", error: describeQwenError(error) }
	}
}
