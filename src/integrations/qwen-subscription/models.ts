// kilocode_change - new file
import { z } from "zod"
import { qwenSubscriptionModelInfo, type ModelRecord } from "@roo-code/types"
import { isQwenSubscriptionAuthError, QwenSubscriptionOAuthError } from "./oauth-client"
import { qwenSubscriptionOAuthManager, subscribeQwenSubscriptionSessionInvalidation, type QwenAccess } from "./oauth"
import { QWEN_SUBSCRIPTION_BASE_URL } from "./oauth-config"
import { qwenGatewayError } from "./gateway-error"

const CACHE_TTL_MS = 5 * 60_000
const MAX_CATALOG_MODELS = 1000
const MAX_CONTEXT_WINDOW = 10_000_000
const catalogSchema = z.object({
	data: z
		.array(
			z.object({
				id: z
					.string()
					.trim()
					.min(1)
					.max(128)
					.regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/),
				context_window_tokens: z.number().int().positive().max(MAX_CONTEXT_WINDOW).optional().catch(undefined),
				input_modalities: z
					.array(
						z
							.string()
							.trim()
							.min(1)
							.max(32)
							.transform((value) => value.toLowerCase()),
					)
					.max(16)
					.optional()
					.catch(undefined),
			}),
		)
		.max(MAX_CATALOG_MODELS),
})

export function parseQwenSubscriptionModels(payload: unknown): ModelRecord {
	const rows = catalogSchema.parse(payload).data
	return Object.fromEntries(
		rows.map((row) => [row.id, qwenSubscriptionModelInfo(row.id, row.context_window_tokens, row.input_modalities)]),
	)
}

let cache: { revision: string; models: ModelRecord; expires: number } | undefined
export function clearQwenSubscriptionModels(): void {
	cache = undefined
}
export function getCachedQwenSubscriptionModels(): ModelRecord {
	return cache?.models ?? {}
}
export function invalidateQwenSubscriptionModels(revision: string | undefined): void {
	if (cache && cache.revision !== revision) clearQwenSubscriptionModels()
}
subscribeQwenSubscriptionSessionInvalidation((revision) => invalidateQwenSubscriptionModels(revision))

function isRedirectFailure(error: unknown): boolean {
	if (!(error instanceof TypeError)) return false
	const cause = (error as TypeError & { cause?: unknown }).cause
	return cause instanceof Error && /redirect/i.test(cause.message)
}

function isTransientCatalogError(error: unknown): boolean {
	return (
		error instanceof QwenSubscriptionOAuthError &&
		(error.status === 408 ||
			error.status === 429 ||
			(error.status !== undefined && error.status >= 500) ||
			error.code === "network_error" ||
			error.code === "request_timeout")
	)
}

async function getStaleModels(error: unknown, access: QwenAccess): Promise<ModelRecord | undefined> {
	if (!cache || cache.revision !== access.revision || !isTransientCatalogError(error)) return undefined
	try {
		await qwenSubscriptionOAuthManager.assertCurrent(access)
	} catch (authError) {
		if (isQwenSubscriptionAuthError(authError)) clearQwenSubscriptionModels()
		throw authError
	}
	return cache.models
}

async function requestModels(access: QwenAccess): Promise<Response> {
	let url: URL
	try {
		url = new URL(`${QWEN_SUBSCRIPTION_BASE_URL}/models`)
	} catch {
		throw new QwenSubscriptionOAuthError("invalid_config", undefined, undefined, undefined, "models")
	}
	if (url.protocol !== "https:" || url.hostname !== "api.qwen.ai" || url.username || url.password) {
		throw new QwenSubscriptionOAuthError("invalid_config", undefined, undefined, undefined, "models")
	}
	try {
		return await fetch(url.toString(), {
			headers: { Accept: "application/json", Authorization: `Bearer ${access.token}` },
			redirect: "error",
			signal: AbortSignal.timeout(5000),
		})
	} catch (error) {
		if (error instanceof QwenSubscriptionOAuthError) throw error
		if (isRedirectFailure(error)) {
			throw new QwenSubscriptionOAuthError("invalid_response", undefined, undefined, undefined, "models")
		}
		if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
			throw new QwenSubscriptionOAuthError("request_timeout", undefined, undefined, undefined, "models")
		}
		throw new QwenSubscriptionOAuthError("network_error", undefined, undefined, undefined, "models")
	}
}

export async function getQwenSubscriptionModels(
	force = false,
	initialAccess?: QwenAccess,
): Promise<{ access: QwenAccess; models: ModelRecord; stale?: boolean }> {
	let access: QwenAccess
	try {
		access = initialAccess ?? (await qwenSubscriptionOAuthManager.getAccess())
		await qwenSubscriptionOAuthManager.assertCurrent(access)
	} catch (error) {
		if (isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
		throw error
	}
	if (cache && cache.revision !== access.revision) clearQwenSubscriptionModels()
	if (!force && cache?.revision === access.revision && cache.expires > Date.now()) {
		return { access, models: cache.models }
	}

	let response: Response
	try {
		response = await requestModels(access)
	} catch (error) {
		const stale = await getStaleModels(error, access)
		if (stale) return { access, models: stale, stale: true }
		if (isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
		throw error
	}
	if (response.status === 401) {
		try {
			access = await qwenSubscriptionOAuthManager.getAccess(access)
			await qwenSubscriptionOAuthManager.assertCurrent(access)
		} catch (error) {
			const stale = await getStaleModels(error, access)
			if (stale) return { access, models: stale, stale: true }
			if (isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
			throw error
		}
		if (cache && cache.revision !== access.revision) clearQwenSubscriptionModels()
		try {
			response = await requestModels(access)
		} catch (error) {
			const stale = await getStaleModels(error, access)
			if (stale) return { access, models: stale, stale: true }
			if (isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
			throw error
		}
	}
	if (!response.ok) {
		const error = qwenGatewayError(response.status, await response.json().catch(() => undefined), response.headers)
		if (isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
		const stale = await getStaleModels(error, access)
		if (stale) return { access, models: stale, stale: true }
		throw error
	}

	let payload: unknown
	try {
		payload = await response.json()
	} catch (error) {
		const requestError =
			error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
				? new QwenSubscriptionOAuthError("request_timeout", undefined, undefined, undefined, "models")
				: new QwenSubscriptionOAuthError(
						"invalid_response",
						response.status,
						"Qwen returned an invalid model catalog.",
						undefined,
						"models",
					)
		const stale = await getStaleModels(requestError, access)
		if (stale) return { access, models: stale, stale: true }
		throw requestError
	}
	let models: ModelRecord
	try {
		models = parseQwenSubscriptionModels(payload)
	} catch {
		throw new QwenSubscriptionOAuthError(
			"invalid_catalog",
			response.status,
			"Qwen returned an invalid model catalog.",
			undefined,
			"models",
		)
	}
	try {
		await qwenSubscriptionOAuthManager.assertCurrent(access)
	} catch (error) {
		if (isQwenSubscriptionAuthError(error)) clearQwenSubscriptionModels()
		throw error
	}
	if (Object.keys(models).length === 0) {
		clearQwenSubscriptionModels()
		throw new Error("No Qwen subscription models available")
	}
	cache = { revision: access.revision, models, expires: Date.now() + CACHE_TTL_MS }
	return { access, models }
}
