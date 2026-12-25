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
} from "./oauth-client"
import { getAuthorizationUrl, getQwenOAuthConfig } from "./oauth-config"

export const QWEN_SUBSCRIPTION_CREDENTIALS_KEY = "qwen-subscription-oauth-credentials"
const schema = z.object({
	attempt: z.string().optional(),
	session: z.object({
		revision: z.string(),
		access_token: z.string().min(1),
		refresh_token: z.string().min(1),
		token_type: z.literal("Bearer"),
		scope: z.string(),
		expires_in: z.number().positive().finite(),
		expiresAt: z.number().finite(),
		clientId: z.string(),
		baseUrl: z.string(),
	}).optional(),
})
type Stored = z.infer<typeof schema>
export type QwenAccess = { token: string; revision: string }
export type QwenDeviceInfo = { url: string; userCode: string; expiresAt: number }

export class QwenSubscriptionOAuthManager {
	private context?: ExtensionContext
	private pending?: AbortController
	constructor(private readonly client = new QwenSubscriptionOAuthClient()) {}

	initialize(context: ExtensionContext): void {
		this.context = context
	}

	private requireContext(): ExtensionContext {
		if (!this.context) throw new Error("Qwen subscription manager is not initialized")
		if (process.env.AGENT_CONFIG) throw new Error("Qwen subscription is not supported in isolated Agent Manager processes yet")
		return this.context
	}

	private async read(): Promise<Stored> {
		const raw = await this.requireContext().secrets.get(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)
		if (!raw) return {}
		let stored: Stored
		try { stored = schema.parse(JSON.parse(raw)) }
		catch { throw new QwenSubscriptionOAuthError("credentials_error", undefined, "Invalid local Qwen credentials") }
		const config = getQwenOAuthConfig()
		if (stored.session && (stored.session.clientId !== config.clientId || stored.session.baseUrl !== config.baseUrl)) {
			throw new QwenSubscriptionOAuthError("credentials_error", undefined, "Qwen credentials belong to a different OAuth registration")
		}
		return stored
	}

	private async readForExplicitLoginOrLogout(): Promise<Stored> {
		try { return await this.read() }
		catch (error) {
			if (error instanceof QwenSubscriptionOAuthError && error.code === "credentials_error") return {}
			throw error
		}
	}

	private async write(value: Stored): Promise<void> {
		const secrets = this.requireContext().secrets
		if (!value.session && !value.attempt) await secrets.delete(QWEN_SUBSCRIPTION_CREDENTIALS_KEY)
		else await secrets.store(QWEN_SUBSCRIPTION_CREDENTIALS_KEY, JSON.stringify(value))
	}

	private async locked<T>(operation: () => Promise<T>): Promise<T> {
		const directory = this.requireContext().globalStorageUri.fsPath
		await mkdir(directory, { recursive: true, mode: 0o700 })
		const release = await lock(path.join(directory, "qwen-subscription-session"), {
			realpath: false,
			stale: 60_000,
			retries: { retries: 150, factor: 1, minTimeout: 250, maxTimeout: 250 },
		})
		try { return await operation() }
		finally { await release() }
	}

	async signIn(onDevice: (device: QwenDeviceInfo) => void): Promise<void> {
		this.cancelSignIn()
		const controller = new AbortController()
		this.pending = controller
		const signal = controller.signal
		const attempt = randomUUID()
		try {
			await this.locked(async () => {
				signal.throwIfAborted()
				await this.write({ ...await this.readForExplicitLoginOrLogout(), attempt })
			})
			signal.throwIfAborted()
			const device: QwenSubscriptionDeviceAuthorization = await this.client.requestDeviceAuthorization(signal)
			signal.throwIfAborted()
			onDevice({ url: getAuthorizationUrl(device.user_code), userCode: device.user_code, expiresAt: device.expiresAt })
			const tokens = await this.client.pollForToken(device, signal)
			await this.locked(async () => {
				signal.throwIfAborted()
				const stored = await this.read()
				if (stored.attempt !== attempt) throw new Error("Qwen sign-in attempt superseded")
				const { clientId, baseUrl } = getQwenOAuthConfig()
				await this.write({ session: { ...tokens, revision: attempt, clientId, baseUrl, expiresAt: Date.now() + tokens.expires_in * 1000 } })
			})
		} finally {
			if (this.pending === controller) this.pending = undefined
			await this.locked(async () => {
				const stored = await this.read()
				if (stored.attempt === attempt) await this.write({ session: stored.session })
			})
		}
	}

	cancelSignIn(): void {
		this.pending?.abort()
	}

	async getSessionRevision(): Promise<string | undefined> {
		return (await this.read()).session?.revision
	}

	async isAuthenticated(): Promise<boolean> {
		return Boolean(await this.getSessionRevision())
	}

	async getAccess(rejected?: QwenAccess): Promise<QwenAccess> {
		return this.locked(async () => {
			const stored = await this.read()
			let session = stored.session
			if (!session || (rejected && session.revision !== rejected.revision)) {
				throw new Error("Qwen account changed or signed out. Sign in again.")
			}
			if (session.expiresAt <= Date.now() + 30_000 || session.access_token === rejected?.token) {
				try {
					const tokens = await this.client.refreshToken(session.refresh_token)
					session = { ...session, ...tokens, expiresAt: Date.now() + tokens.expires_in * 1000 }
					await this.write({ ...stored, session })
				} catch (error) {
					if (error instanceof QwenSubscriptionOAuthError && error.code === "invalid_grant") {
						await this.write({ attempt: stored.attempt })
					}
					throw error
				}
			}
			return { token: session.access_token, revision: session.revision }
		})
	}

	async assertCurrent(access: QwenAccess): Promise<void> {
		if ((await this.read()).session?.revision !== access.revision) {
			throw new Error("Qwen account changed or signed out")
		}
	}

	async getUserInfo(initialAccess?: QwenAccess) {
		let access = initialAccess ?? await this.getAccess()
		await this.assertCurrent(access)
		try {
			const info = await this.client.getUserInfo(access.token)
			await this.assertCurrent(access)
			return info
		} catch (error) {
			if (!(error instanceof QwenSubscriptionOAuthError) || error.status !== 401) throw error
			access = await this.getAccess(access)
			const info = await this.client.getUserInfo(access.token)
			await this.assertCurrent(access)
			return info
		}
	}

	async signOut(): Promise<void> {
		this.cancelSignIn()
		const token = await this.locked(async () => {
			const stored = await this.readForExplicitLoginOrLogout()
			await this.write({})
			return stored.session?.refresh_token
		})
		if (token) {
			try { await this.client.revokeToken(token) }
			catch { console.warn("Qwen subscription remote revocation failed; local session removed") }
		}
	}
}

export const qwenSubscriptionOAuthManager = new QwenSubscriptionOAuthManager()
