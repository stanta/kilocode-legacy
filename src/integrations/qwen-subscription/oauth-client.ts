/**
 * @license
 * Copyright 2026 Google LLC
 * Copyright 2026 Qwen Team
 * SPDX-License-Identifier: Apache-2.0
 */

import { z } from "zod"

import { getQwenOAuthConfig } from "./oauth-config"

function createAbortError(message = "The operation was aborted."): Error {
	const error = new Error(message)
	error.name = "AbortError"
	return error
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason ?? createAbortError())
			return
		}
		let timer: ReturnType<typeof setTimeout>
		const onAbort = () => {
			clearTimeout(timer)
			signal?.removeEventListener("abort", onAbort)
			reject(signal?.reason ?? createAbortError())
		}
		timer = setTimeout(
			() => {
				signal?.removeEventListener("abort", onAbort)
				resolve()
			},
			Math.max(0, ms),
		)
		signal?.addEventListener("abort", onAbort, { once: true })
	})
}

const MAX_STRING_LENGTH = 16_384
const MAX_DEVICE_LIFETIME_SECONDS = 24 * 60 * 60
const MAX_POLL_INTERVAL_SECONDS = 60 * 60
const MAX_TOKEN_LIFETIME_SECONDS = 365 * 24 * 60 * 60
const MAX_TIMER_MS = 2_147_483_647

const httpsUrlSchema = z
	.string()
	.max(2048)
	.url()
	.refine((value) => {
		const url = new URL(value)
		return url.protocol === "https:" && !url.username && !url.password
	})

const deviceSchema = z.object({
	device_code: z.string().min(1).max(MAX_STRING_LENGTH),
	user_code: z
		.string()
		.trim()
		.min(1)
		.max(128)
		.regex(/^[\x20-\x7e]+$/),
	verification_uri: httpsUrlSchema,
	verification_uri_complete: httpsUrlSchema,
	expires_in: z.number().positive().finite().max(MAX_DEVICE_LIFETIME_SECONDS),
	interval: z.number().positive().finite().max(MAX_POLL_INTERVAL_SECONDS),
})
const tokenSchema = z.object({
	access_token: z.string().min(1).max(MAX_STRING_LENGTH),
	refresh_token: z.string().min(1).max(MAX_STRING_LENGTH),
	token_type: z.literal("Bearer"),
	expires_in: z.number().positive().finite().max(MAX_TOKEN_LIFETIME_SECONDS),
	scope: z.string().max(1024),
})
const userInfoSchema = z.object({
	sub: z.string().trim().min(1).max(256),
	name: z.string().trim().max(256).nullish(),
	email: z.string().trim().max(320).nullish(),
	member_type: z.string().trim().max(64).nullish(),
})
const errorSchema = z.object({
	error: z
		.string()
		.min(1)
		.max(64)
		.regex(/^[A-Za-z0-9_.:-]+$/),
})

const SAFE_ERROR_DESCRIPTIONS: Record<string, string> = {
	access_denied: "Qwen authorization was denied.",
	authorization_pending: "Qwen authorization is pending.",
	slow_down: "Qwen requested slower polling.",
	expired_token: "Qwen authorization expired.",
	invalid_grant: "Qwen authorization is no longer valid.",
	invalid_client: "Qwen OAuth client was rejected.",
	invalid_request: "Qwen rejected the OAuth request.",
	unsupported_grant_type: "Qwen rejected the OAuth grant type.",
	invalid_scope: "Qwen rejected the requested OAuth scope.",
	server_error: "Qwen authorization service failed.",
	temporarily_unavailable: "Qwen authorization service is temporarily unavailable.",
}

export type QwenSubscriptionDeviceAuthorization = z.infer<typeof deviceSchema> & { readonly expiresAt: number }
export type QwenSubscriptionTokens = z.infer<typeof tokenSchema>
export type QwenSubscriptionUserInfo = {
	sub: string
	name: string
	email: string
	member_type: string
}
export type QwenSubscriptionOAuthStage =
	| "device"
	| "exchange"
	| "credentials"
	| "userinfo"
	| "refresh"
	| "revoke"
	| "cleanup"
	| "models"

export class QwenSubscriptionOAuthError extends Error {
	constructor(
		readonly code: string,
		readonly status?: number,
		readonly description?: string,
		readonly retryAfterMs?: number,
		readonly stage?: QwenSubscriptionOAuthStage,
	) {
		super(description ? `${code}: ${description}` : code)
		this.name = "QwenSubscriptionOAuthError"
	}
}

export function isQwenSubscriptionAuthError(error: unknown): boolean {
	if (!(error instanceof QwenSubscriptionOAuthError)) return false
	return (
		error.status === 401 ||
		error.code === "invalid_grant" ||
		error.code === "session_changed" ||
		error.code === "not_authenticated" ||
		error.code === "credentials_error"
	)
}

function isTimeoutError(error: unknown): boolean {
	return error instanceof Error && error.name === "TimeoutError"
}

function isRedirectFailure(error: unknown): boolean {
	if (!(error instanceof TypeError)) return false
	const cause = (error as TypeError & { cause?: unknown }).cause
	return cause instanceof Error && /redirect/i.test(cause.message)
}

export function toSubscriptionOAuthError(
	error: unknown,
	stage: QwenSubscriptionOAuthStage,
): QwenSubscriptionOAuthError {
	if (error instanceof QwenSubscriptionOAuthError) {
		return new QwenSubscriptionOAuthError(
			error.code,
			error.status,
			error.description,
			error.retryAfterMs,
			error.stage ?? stage,
		)
	}
	if (isRedirectFailure(error)) {
		return new QwenSubscriptionOAuthError("invalid_response", undefined, undefined, undefined, stage)
	}
	return new QwenSubscriptionOAuthError(
		stage === "credentials" || stage === "cleanup"
			? "credentials_error"
			: isTimeoutError(error)
				? "request_timeout"
				: error instanceof TypeError
					? "network_error"
					: "operation_failed",
		undefined,
		undefined,
		undefined,
		stage,
	)
}

export function retryAfterMs(value: string | null): number | undefined {
	if (!value) return undefined
	const seconds = Number(value)
	const parsed = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
	return Number.isFinite(parsed) ? Math.max(0, parsed) : undefined
}

const REQUEST_TIMEOUT_MS = 30_000

type QwenSubscriptionOAuthEndpoint = "device/code" | "token" | "userinfo" | "revoke"

function endpointStage(
	endpoint: QwenSubscriptionOAuthEndpoint,
	form?: Record<string, string>,
): QwenSubscriptionOAuthStage {
	if (endpoint === "device/code") return "device"
	if (endpoint === "token") {
		return form?.["grant_type"] === "refresh_token" ? "refresh" : "exchange"
	}
	if (endpoint === "revoke") return "revoke"
	return "userinfo"
}

/**
 * Device-code OAuth client for the Qwen membership service.
 *
 * Mirrors the device flow contract: request a code, poll the token endpoint
 * until the browser approves it, refresh rotating pairs, and revoke on
 * sign-out. Errors keep the OAuth code, HTTP status and Retry-After so the
 * UI can distinguish expiry, denial and rate limiting.
 */
export class QwenSubscriptionOAuthClient {
	private readonly config = getQwenOAuthConfig()

	private async request<T>(
		endpoint: QwenSubscriptionOAuthEndpoint,
		schema: z.ZodType<T> | null,
		signal?: AbortSignal,
		form?: Record<string, string>,
		accessToken?: string,
	): Promise<T> {
		const stage = endpointStage(endpoint, form)
		const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
		try {
			requestSignal.throwIfAborted()
			let url: URL
			try {
				url = new URL(`/api/oauth/${endpoint}`, this.config.baseUrl)
			} catch {
				throw new QwenSubscriptionOAuthError("invalid_config", undefined, undefined, undefined, stage)
			}
			if (url.protocol !== "https:" || url.hostname !== "auth.qwen.ai" || url.username || url.password) {
				throw new QwenSubscriptionOAuthError("invalid_config", undefined, undefined, undefined, stage)
			}
			const response = await fetch(url.toString(), {
				method: form ? "POST" : "GET",
				headers: {
					Accept: "application/json",
					...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
					...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
				},
				...(form ? { body: new URLSearchParams(form).toString() } : {}),
				redirect: "error",
				signal: requestSignal,
			})
			if (response.ok && !schema) return undefined as T
			const data: unknown = await response.json().catch(() => undefined)
			requestSignal.throwIfAborted()
			if (!response.ok) {
				const parsed = errorSchema.safeParse(data)
				const code = parsed.success ? parsed.data.error : "invalid_response"
				throw new QwenSubscriptionOAuthError(
					code,
					response.status,
					SAFE_ERROR_DESCRIPTIONS[code],
					retryAfterMs(response.headers.get("Retry-After")),
					stage,
				)
			}
			const parsed = schema!.safeParse(data)
			if (!parsed.success) {
				throw new QwenSubscriptionOAuthError("invalid_response", response.status, undefined, undefined, stage)
			}
			return parsed.data
		} catch (error) {
			signal?.throwIfAborted()
			if (error instanceof Error && error.name === "AbortError") {
				throw new QwenSubscriptionOAuthError("request_timeout", undefined, undefined, undefined, stage)
			}
			if (!(error instanceof QwenSubscriptionOAuthError) && !isTimeoutError(error) && !isRedirectFailure(error)) {
				throw new QwenSubscriptionOAuthError("network_error", undefined, undefined, undefined, stage)
			}
			throw toSubscriptionOAuthError(error, stage)
		}
	}

	async requestDeviceAuthorization(signal?: AbortSignal): Promise<QwenSubscriptionDeviceAuthorization> {
		const data = await this.request("device/code", deviceSchema, signal, {
			client_id: this.config.clientId,
			scope: "model:invoke profile:read",
		})
		return { ...data, expiresAt: Date.now() + data.expires_in * 1000 }
	}

	async pollForToken(
		authorization: QwenSubscriptionDeviceAuthorization,
		signal?: AbortSignal,
	): Promise<QwenSubscriptionTokens> {
		signal?.throwIfAborted()
		const expiredError = () =>
			new QwenSubscriptionOAuthError("expired_token", undefined, undefined, undefined, "exchange")
		if (Date.now() >= authorization.expiresAt) throw expiredError()
		let interval = authorization.interval * 1000
		let waitMs = interval
		while (true) {
			signal?.throwIfAborted()
			const remainingBefore = authorization.expiresAt - Date.now()
			if (remainingBefore <= 0) throw expiredError()
			await delay(Math.min(Math.max(0, waitMs), remainingBefore, MAX_TIMER_MS), signal)
			signal?.throwIfAborted()
			if (Date.now() >= authorization.expiresAt) throw expiredError()
			try {
				const remaining = authorization.expiresAt - Date.now()
				const deadline =
					remaining <= REQUEST_TIMEOUT_MS
						? AbortSignal.timeout(Math.max(1, Math.floor(remaining)))
						: undefined
				const requestSignal = deadline ? (signal ? AbortSignal.any([signal, deadline]) : deadline) : signal
				const tokens = await this.request("token", tokenSchema, requestSignal, {
					grant_type: "urn:ietf:params:oauth:grant-type:device_code",
					client_id: this.config.clientId,
					device_code: authorization.device_code,
				})
				signal?.throwIfAborted()
				if (Date.now() >= authorization.expiresAt) throw expiredError()
				return tokens
			} catch (error) {
				signal?.throwIfAborted()
				if (Date.now() >= authorization.expiresAt) throw expiredError()
				if (isTimeoutError(error)) {
					// The poll deadline fired just before the expiry timestamp.
					waitMs = Math.max(interval, waitMs * 2)
					continue
				}
				if (!(error instanceof QwenSubscriptionOAuthError)) throw error
				if (error.status === 400 && error.code === "authorization_pending") {
					waitMs = Math.max(interval, error.retryAfterMs ?? 0)
					continue
				}
				if (error.status === 400 && error.code === "slow_down") {
					interval += 5000
					waitMs = Math.max(interval, error.retryAfterMs ?? 0)
					continue
				}
				// Transient failures back off; contract violations end the flow.
				const transient =
					error.status === 408 ||
					error.status === 429 ||
					(error.status !== undefined && error.status >= 500) ||
					error.code === "network_error" ||
					error.code === "request_timeout"
				if (!transient) throw error
				waitMs = Math.max(interval, waitMs * 2, error.retryAfterMs ?? 0)
			}
		}
	}

	refreshToken(refreshToken: string, signal?: AbortSignal): Promise<QwenSubscriptionTokens> {
		return this.request("token", tokenSchema, signal, {
			grant_type: "refresh_token",
			client_id: this.config.clientId,
			refresh_token: refreshToken,
		})
	}

	revokeToken(
		token: string,
		tokenTypeHint: "refresh_token" | "access_token" = "refresh_token",
		signal?: AbortSignal,
	): Promise<void> {
		return this.request<void>("revoke", null, signal, {
			client_id: this.config.clientId,
			token,
			token_type_hint: tokenTypeHint,
		})
	}

	async getUserInfo(accessToken: string, signal?: AbortSignal): Promise<QwenSubscriptionUserInfo> {
		const info = await this.request("userinfo", userInfoSchema, signal, undefined, accessToken)
		return {
			sub: info.sub,
			name: info.name ?? "",
			email: info.email ?? "",
			member_type: info.member_type ?? "",
		}
	}
}
