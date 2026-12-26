// kilocode_change - new file
import { QwenSubscriptionOAuthError, retryAfterMs } from "./oauth-client"

type ErrorDetail = { code?: unknown; message?: unknown; quota?: { reset_at?: unknown }; request_id?: unknown }

export function qwenGatewayError(status: number, payload: unknown, headers?: Headers): QwenSubscriptionOAuthError {
	const root = payload && typeof payload === "object" ? (payload as ErrorDetail & { error?: ErrorDetail }) : {}
	const detail = root.error && typeof root.error === "object" ? root.error : root
	const code =
		typeof detail.code === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(detail.code) ? detail.code : "gateway_error"
	let description =
		status === 401
			? "Qwen authorization expired. Sign in again."
			: status === 402
				? "Qwen subscription quota exhausted. Check your subscription."
				: status === 403
					? "Qwen denied access. Check your subscription and selected model."
					: status === 429
						? "Qwen rate limit reached. Try again later."
						: `Qwen gateway request failed (HTTP ${status}).`
	// Only reproduce known generic diagnostic phrases; arbitrary server text may contain credentials or prompts.
	if (
		typeof detail.message === "string" &&
		/^(?:rate limit (?:reached|exceeded)|(?:insufficient|exceeded) quota|quota (?:exhausted|exceeded)|(?:service|server|model) (?:unavailable|overloaded)|capacity (?:exceeded|unavailable)|access denied|subscription required)[.!]?$/i.test(
			detail.message.trim(),
		)
	) {
		description += ` Server: ${detail.message.trim()}`
	}
	const resetAt = detail.quota?.reset_at
	if (
		status === 402 &&
		code === "insufficient_quota" &&
		typeof resetAt === "number" &&
		Number.isSafeInteger(resetAt) &&
		resetAt > 0 &&
		resetAt < 1e11
	) {
		description += ` Credits reset at ${new Date(resetAt * 1000).toISOString()}.`
	}
	const requestId = detail.request_id ?? headers?.get("x-request-id") ?? headers?.get("x-gateway-request-id")
	if (typeof requestId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(requestId))
		description += ` Request ID: ${requestId}`
	return new QwenSubscriptionOAuthError(code, status, description, retryAfterMs(headers?.get("Retry-After") ?? null))
}
