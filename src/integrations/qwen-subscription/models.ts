// kilocode_change - new file
import { z } from "zod"
import { qwenSubscriptionModelInfo, type ModelRecord } from "@roo-code/types"
import { qwenSubscriptionOAuthManager, type QwenAccess } from "./oauth"
import { QWEN_SUBSCRIPTION_BASE_URL } from "./oauth-config"
import { qwenGatewayError } from "./gateway-error"

const catalogSchema = z.object({
	data: z.array(z.object({
		id: z.string().trim().min(1),
		context_window_tokens: z.number().int().positive().optional(),
		input_modalities: z.array(z.string()).optional(),
	})),
})

export function parseQwenSubscriptionModels(payload: unknown): ModelRecord {
	const rows = catalogSchema.parse(payload).data
	return Object.fromEntries(rows.map((row) => [
		row.id,
		qwenSubscriptionModelInfo(row.id, row.context_window_tokens, row.input_modalities),
	]))
}

let cache: { revision: string; models: ModelRecord; expires: number } | undefined
export function clearQwenSubscriptionModels(): void { cache = undefined }
export function getCachedQwenSubscriptionModels(): ModelRecord { return cache?.models ?? {} }
export function invalidateQwenSubscriptionModels(revision: string | undefined): void {
	if (cache && cache.revision !== revision) clearQwenSubscriptionModels()
}

async function requestModels(access: QwenAccess): Promise<Response> {
	return fetch(`${QWEN_SUBSCRIPTION_BASE_URL}/models`, {
		headers: { Accept: "application/json", Authorization: `Bearer ${access.token}` },
		redirect: "error",
		signal: AbortSignal.timeout(5000),
	})
}

export async function getQwenSubscriptionModels(force = false, initialAccess?: QwenAccess): Promise<{ access: QwenAccess; models: ModelRecord }> {
	let access = initialAccess ?? await qwenSubscriptionOAuthManager.getAccess()
	await qwenSubscriptionOAuthManager.assertCurrent(access)
	if (!force && cache?.revision === access.revision && cache.expires > Date.now()) {
		return { access, models: cache.models }
	}
	let response = await requestModels(access)
	if (response.status === 401) {
		access = await qwenSubscriptionOAuthManager.getAccess(access)
		response = await requestModels(access)
	}
	if (!response.ok) throw qwenGatewayError(response.status, await response.json().catch(() => undefined), response.headers)
	const models = parseQwenSubscriptionModels(await response.json())
	await qwenSubscriptionOAuthManager.assertCurrent(access)
	if (Object.keys(models).length === 0) throw new Error("No Qwen subscription models available")
	cache = { revision: access.revision, models, expires: Date.now() + 5 * 60_000 }
	return { access, models }
}
