// kilocode_change - new file
import { randomUUID } from "node:crypto"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { lock } from "proper-lockfile"
import type { ExtensionContext } from "vscode"
import { z } from "zod"
import {
	QwenSubscriptionOAuthClient,
	QwenSubscriptionOAuthError,
	type QwenSubscriptionDeviceAuthorization,
	type QwenSubscriptionUserInfo,
} from "./oauth-client"
import { getAuthorizationUrl, getQwenOAuthConfig } from "./oauth-config"

export const QWEN_SUBSCRIPTION_CREDENTIALS_KEY = "qwen-subscription-oauth-credentials"
const REFRESH_SKEW_MS = 30_000
const MAX_TOKEN_LENGTH = 16_384
const MAX_TOKEN_LIFETIME_SECONDS = 365 * 24 * 60 * 60
const schema = z.object({
	attempt: z.string().min(1).max(128).optional(),
	session: z
		.object({
			revision: z.string().min(1).max(128),
			access_token: z.string().min(1).max(MAX_TOKEN_LENGTH),
			refresh_token: z.string().min(1).max(MAX_TOKEN_LENGTH),
			token_type: z.literal("Bearer"),
			scope: z.string().max(1024),
			expires_in: z.number().positive().finite().max(MAX_TOKEN_LIFETIME_SECONDS),
			expiresAt: z.number().finite(),
			clientId: z.string().min(1).max(128),
			baseUrl: z.string().min(1).max(2048),
		})
		.optional(),
})
type Stored = z.infer<typeof schema>
type Session = NonNullable<Stored["session"]>
export type QwenAccess = { token: string; revision: string }
export type QwenDeviceInfo = { url: string; userCode: string; expiresAt: number }

type SessionInvalidationListener = (revision: string | undefined) => void
const sessionInvalidationListeners = new Set<SessionInvalidationListener>()

export function subscribeQwenSubscriptionSessionInvalidation(listener: SessionInvalidationListener): () => void {
	sessionInvalidationListeners.add(listener)
	return () => {
		sessionInvalidationListeners.delete(listener)
	}
}

function notifySessionInvalidation(revision: string | undefined): void {
	for (const listener of sessionInvalidationListeners) {
		try {
			listener(revision)
		} catch {
			console.warn("Qwen subscription session invalidation listener failed")
		}
	}
}

function abortedError(message = "The operation was aborted."): Error {
	const error = new Error(message)
	error.name = "AbortError"
	return error
}

export class QwenSubscriptionOAuthManager {
	private context?: ExtensionContext
	private pending?: { controller: AbortController; attempt: string }
	private activeRequests = new Set<AbortController>()
	private signingOut = false
	private observedRevision?: string
	constructor(private readonly client = new QwenSubscriptionOAuthClient()) {}

	initialize(context: ExtensionContext): void {
		if (this.context && this.context !== context) {
			this.cancelSignIn()
			this.abortActiveRequests()
			this.signingOut = false
			this.observeRevision(undefined)
		}
		this.context = context
	}

	private requireContext(): ExtensionContext {
		if (!this.context) throw new Error("Qwen subscription manager is not initialized")
		if (process.env.AGENT_CONFIG)
			throw new Error("Qwen subscription is not supported in isolated Agent Manager processes yet")
		return this.context
	}

	private observeRevision(revision: string | undefined): void {
		if (this.observedRevision === revision) return
		this.observedRevision = revision
		notifySessionInvalidation(revision)
	}

	private async read(): Promise<Stored> {
		const raw = await this.requireContext().secrets.get(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)
		if (!raw) {
			this.observeRevision(undefined)
			return {}
		}
		let stored: Stored
		try {
			stored = schema.parse(JSON.parse(raw))
		} catch {
			this.observeRevision(undefined)
			throw new QwenSubscriptionOAuthError("credentials_error", undefined, "Invalid local Qwen credentials")
		}
		const config = getQwenOAuthConfig()
		if (
			stored.session &&
			(stored.session.clientId !== config.clientId || stored.session.baseUrl !== config.baseUrl)
		) {
			this.observeRevision(undefined)
			throw new QwenSubscriptionOAuthError(
				"credentials_error",
				undefined,
				"Qwen credentials belong to a different OAuth registration",
			)
		}
		this.observeRevision(stored.session?.revision)
		return stored
	}

	private async readForExplicitLoginOrLogout(): Promise<Stored> {
		try {
			return await this.read()
		} catch (error) {
			if (error instanceof QwenSubscriptionOAuthError && error.code === "credentials_error") return {}
			throw error
		}
	}

	private async write(value: Stored): Promise<void> {
		const secrets = this.requireContext().secrets
		if (!value.session && !value.attempt) await secrets.delete(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)
		else await secrets.store(QWEN_SUBSCRIPTION_CREDENTIALS_KEY, JSON.stringify(value))
		this.observeRevision(value.session?.revision)
	}

	private async locked<T>(operation: () => Promise<T>): Promise<T> {
		const directory = this.requireContext().globalStorageUri.fsPath
		await mkdir(directory, { recursive: true, mode: 0o700 })
		const release = await lock(path.join(directory, "qwen-subscription-session"), {
			realpath: false,
			stale: 60_000,
			retries: { retries: 150, factor: 1, minTimeout: 250, maxTimeout: 250 },
		})
		try {
			return await operation()
		} finally {
			await release()
		}
	}

	private sessionChangedError(
		message = "Qwen account changed or signed out. Sign in again.",
	): QwenSubscriptionOAuthError {
		return new QwenSubscriptionOAuthError("session_changed", 401, message)
	}

	private matchesSession(
		session: Session | undefined,
		expected: { revision: string; access_token: string; refresh_token: string },
	): boolean {
		return (
			Boolean(session) &&
			session!.revision === expected.revision &&
			session!.access_token === expected.access_token &&
			session!.refresh_token === expected.refresh_token
		)
	}

	private shouldClearCredentials(error: unknown): error is QwenSubscriptionOAuthError {
		if (!(error instanceof QwenSubscriptionOAuthError) || error.code !== "invalid_grant") return false
		return (
			error.status !== 402 &&
			error.status !== 403 &&
			error.status !== 429 &&
			!(error.status !== undefined && error.status >= 500)
		)
	}

	private abortActiveRequests(): void {
		for (const controller of [...this.activeRequests]) controller.abort()
	}

	async signIn(onDevice: (device: QwenDeviceInfo) => void): Promise<void> {
		this.cancelSignIn()
		if (this.signingOut) throw abortedError("Qwen sign-out is in progress.")
		const controller = new AbortController()
		const attempt = randomUUID()
		this.pending = { controller, attempt }
		const signal = controller.signal
		const ensureActive = () => {
			if (this.pending?.attempt !== attempt || signal.aborted) {
				throw signal.reason ?? abortedError()
			}
		}
		let markerWritten = false
		let committed = false
		try {
			await this.locked(async () => {
				ensureActive()
				const stored = await this.readForExplicitLoginOrLogout()
				ensureActive()
				await this.write({ ...stored, attempt })
				markerWritten = true
			})
			ensureActive()
			const device: QwenSubscriptionDeviceAuthorization = await this.client.requestDeviceAuthorization(signal)
			ensureActive()
			onDevice({
				url: getAuthorizationUrl(device.user_code),
				userCode: device.user_code,
				expiresAt: device.expiresAt,
			})
			ensureActive()
			const tokens = await this.client.pollForToken(device, signal)
			ensureActive()
			await this.locked(async () => {
				ensureActive()
				const previous = await this.read()
				if (previous.attempt !== attempt) throw abortedError("Qwen sign-in was superseded.")
				ensureActive()
				const { clientId, baseUrl } = getQwenOAuthConfig()
				await this.write({
					session: {
						...tokens,
						revision: attempt,
						clientId,
						baseUrl,
						expiresAt: Date.now() + tokens.expires_in * 1000,
					},
				})
				try {
					ensureActive()
				} catch (error) {
					try {
						await this.write(previous)
					} catch {
						console.warn("Qwen subscription sign-in rollback failed")
					}
					throw error
				}
				committed = true
			})
		} finally {
			if (this.pending?.attempt === attempt) this.pending = undefined
			if (!committed && markerWritten) {
				try {
					await this.locked(async () => {
						const stored = await this.read()
						if (stored.attempt === attempt) await this.write({ session: stored.session })
					})
				} catch {
					console.warn("Qwen subscription sign-in cleanup failed; sign in again if needed")
				}
			}
		}
	}

	cancelSignIn(): void {
		const pending = this.pending
		this.pending = undefined
		pending?.controller.abort()
	}

	async getSessionRevision(): Promise<string | undefined> {
		return (await this.read()).session?.revision
	}

	async isAuthenticated(): Promise<boolean> {
		return Boolean(await this.getSessionRevision())
	}

	async getAccess(rejected?: QwenAccess): Promise<QwenAccess> {
		return this.locked(async () => {
			if (this.signingOut) throw this.sessionChangedError()
			const stored = await this.read()
			if (this.signingOut) throw this.sessionChangedError()
			let session = stored.session
			if (!session || (rejected && session.revision !== rejected.revision)) {
				throw this.sessionChangedError()
			}
			if (session.expiresAt <= Date.now() + REFRESH_SKEW_MS || session.access_token === rejected?.token) {
				const expected = {
					revision: session.revision,
					access_token: session.access_token,
					refresh_token: session.refresh_token,
				}
				const controller = new AbortController()
				this.activeRequests.add(controller)
				try {
					if (this.signingOut) throw this.sessionChangedError()
					const tokens = await this.client.refreshToken(session.refresh_token, controller.signal)
					if (controller.signal.aborted || this.signingOut) throw this.sessionChangedError()
					const current = await this.read()
					if (
						controller.signal.aborted ||
						this.signingOut ||
						!this.matchesSession(current.session, expected)
					) {
						throw this.sessionChangedError()
					}
					session = { ...current.session!, ...tokens, expiresAt: Date.now() + tokens.expires_in * 1000 }
					await this.write({ ...current, session })
					if (controller.signal.aborted || this.signingOut) throw this.sessionChangedError()
				} catch (error) {
					if (controller.signal.aborted || this.signingOut) {
						if (this.signingOut) throw this.sessionChangedError()
						throw controller.signal.reason ?? abortedError()
					}
					if (this.shouldClearCredentials(error)) {
						const current = await this.read()
						if (!this.matchesSession(current.session, expected)) throw this.sessionChangedError()
						await this.write({ attempt: current.attempt })
					}
					throw error
				} finally {
					this.activeRequests.delete(controller)
				}
			}
			return { token: session.access_token, revision: session.revision }
		})
	}

	async assertCurrent(access: QwenAccess): Promise<void> {
		if ((await this.read()).session?.revision !== access.revision) {
			throw this.sessionChangedError("Qwen account changed or signed out")
		}
	}

	private async requestUserInfo(access: QwenAccess): Promise<QwenSubscriptionUserInfo> {
		const controller = new AbortController()
		this.activeRequests.add(controller)
		try {
			if (this.signingOut) throw this.sessionChangedError()
			return await this.client.getUserInfo(access.token, controller.signal)
		} finally {
			this.activeRequests.delete(controller)
		}
	}

	async getUserInfo(initialAccess?: QwenAccess): Promise<QwenSubscriptionUserInfo> {
		let access = initialAccess ?? (await this.getAccess())
		await this.assertCurrent(access)
		try {
			const info = await this.requestUserInfo(access)
			await this.assertCurrent(access)
			return info
		} catch (error) {
			if (!(error instanceof QwenSubscriptionOAuthError) || error.status !== 401) throw error
			access = await this.getAccess(access)
			const info = await this.requestUserInfo(access)
			await this.assertCurrent(access)
			return info
		}
	}

	async signOut(): Promise<void> {
		this.signingOut = true
		this.cancelSignIn()
		this.abortActiveRequests()
		let token: string | undefined
		try {
			token = await this.locked(async () => {
				const stored = await this.readForExplicitLoginOrLogout()
				await this.write({})
				return stored.session?.refresh_token
			})
		} finally {
			this.signingOut = false
		}
		if (token) {
			try {
				await this.client.revokeToken(token)
			} catch {
				console.warn("Qwen subscription remote revocation failed; local session removed")
			}
		}
	}
}

export const qwenSubscriptionOAuthManager = new QwenSubscriptionOAuthManager()
