// kilocode_change - new file
import * as vscode from "vscode"
import type { ClineProvider } from "./ClineProvider"
import {
	qwenSubscriptionOAuthManager as manager,
	subscribeQwenSubscriptionSessionInvalidation,
	type QwenDeviceInfo,
} from "../../integrations/qwen-subscription/oauth"
import { QWEN_PLANS_URL } from "../../integrations/qwen-subscription/oauth-config"
import { clearQwenSubscriptionModels } from "../../integrations/qwen-subscription/models"
import { describeQwenError, getQwenSubscriptionStatus } from "../../integrations/qwen-subscription/status"
import type { QwenSubscriptionStatus } from "@roo-code/types"

let device: QwenDeviceInfo | undefined
let generation = 0
let signingIn = false
let checkSequence = 0
let lastStatus: QwenSubscriptionStatus | undefined
let lastRevision: string | undefined
subscribeQwenSubscriptionSessionInvalidation((revision) => {
	if (lastRevision !== undefined && revision !== lastRevision) {
		lastStatus = undefined
		lastRevision = undefined
		checkSequence++
	}
})

export async function handleQwenSubscriptionMessage(provider: ClineProvider, action: string): Promise<void> {
	const post = (status: QwenSubscriptionStatus) =>
		provider.postMessageToWebview({ type: "qwenSubscriptionStatus", qwenSubscriptionStatus: status })
	let actionGeneration = generation
	const check = async () => {
		const current = generation
		const sequence = ++checkSequence
		if (signingIn) {
			post({ connected: false, phase: "waiting", device })
			return
		}
		const revision = await manager.getSessionRevision().catch(() => undefined)
		if (current !== generation || sequence !== checkSequence) return
		const previous = revision && revision === lastRevision ? lastStatus : undefined
		post({
			connected: !!revision,
			phase: "checking",
			...(previous ? { email: previous.email, plan: previous.plan } : {}),
		})
		const status = await getQwenSubscriptionStatus()
		const finalRevision = await manager.getSessionRevision().catch(() => undefined)
		if (current !== generation || sequence !== checkSequence || revision !== finalRevision) return
		const result =
			status.connected && previous && status.phase === "error"
				? { ...status, email: previous.email, plan: previous.plan }
				: status
		lastRevision = finalRevision
		lastStatus = result
		post(result)
	}
	try {
		switch (action) {
			case "qwenSubscriptionSignIn": {
				const current = ++generation
				actionGeneration = current
				signingIn = true
				device = undefined
				post({ connected: false, phase: "waiting" })
				try {
					await manager.signIn((info) => {
						if (current !== generation) return
						device = info
						post({ connected: false, phase: "waiting", device: info })
						void vscode.env.openExternal(vscode.Uri.parse(info.url)).then(undefined, () => {
							// The verification code and open button remain available.
							provider.log("Could not open Qwen browser authorization")
						})
					})
					if (current !== generation) return
					clearQwenSubscriptionModels()
					signingIn = false
					device = undefined
					await check()
				} catch (error) {
					if (current !== generation) return
					signingIn = false
					device = undefined
					const connected = await manager.isAuthenticated()
					if (current !== generation) return
					post({
						connected,
						phase: "error",
						error: describeQwenError(error),
					})
				}
				return
			}
			case "qwenSubscriptionCancel":
			case "qwenSubscriptionSignOut":
				++generation
				actionGeneration = generation
				++checkSequence
				lastStatus = undefined
				lastRevision = undefined
				signingIn = false
				device = undefined
				manager.cancelSignIn()
				if (action === "qwenSubscriptionSignOut") {
					clearQwenSubscriptionModels()
					await manager.signOut()
				}
				await check()
				return
			case "qwenSubscriptionOpenBrowser":
				if (device && device.expiresAt > Date.now()) await vscode.env.openExternal(vscode.Uri.parse(device.url))
				return
			case "qwenSubscriptionCopyCode":
				if (device && device.expiresAt > Date.now()) await vscode.env.clipboard.writeText(device.userCode)
				return
			case "qwenSubscriptionOpenPlans":
				await vscode.env.openExternal(vscode.Uri.parse(QWEN_PLANS_URL))
				return
			default:
				await check()
		}
	} catch (error) {
		if (actionGeneration === generation) post({ connected: false, phase: "error", error: describeQwenError(error) })
	}
}
