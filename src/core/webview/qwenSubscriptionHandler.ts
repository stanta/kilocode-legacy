// kilocode_change - new file
import * as vscode from "vscode"
import type { ClineProvider } from "./ClineProvider"
import { qwenSubscriptionOAuthManager as manager, type QwenDeviceInfo } from "../../integrations/qwen-subscription/oauth"
import { QWEN_PLANS_URL } from "../../integrations/qwen-subscription/oauth-config"
import { clearQwenSubscriptionModels } from "../../integrations/qwen-subscription/models"
import { describeQwenError, getQwenSubscriptionStatus } from "../../integrations/qwen-subscription/status"
import type { QwenSubscriptionStatus } from "@roo-code/types"

let device: QwenDeviceInfo | undefined
let generation = 0
let signingIn = false

export async function handleQwenSubscriptionMessage(provider: ClineProvider, action: string): Promise<void> {
	const post = (status: QwenSubscriptionStatus) => provider.postMessageToWebview({ type: "qwenSubscriptionStatus", qwenSubscriptionStatus: status })
	const check = async () => {
		const current = generation
		if (signingIn) { post({ connected: false, phase: "waiting", device }); return }
		post({ connected: false, phase: "checking" })
		const status = await getQwenSubscriptionStatus()
		if (current === generation) post(status)
	}
	try {
		switch (action) {
			case "qwenSubscriptionSignIn": {
				const current = ++generation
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
					post({ connected: await manager.isAuthenticated(), phase: "error", error: describeQwenError(error) })
				}
				return
			}
			case "qwenSubscriptionCancel":
			case "qwenSubscriptionSignOut":
				++generation
				signingIn = false
				device = undefined
				manager.cancelSignIn()
				if (action === "qwenSubscriptionSignOut") { clearQwenSubscriptionModels(); await manager.signOut() }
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
			default: await check()
		}
	} catch (error) {
		post({ connected: false, phase: "error", error: describeQwenError(error) })
	}
}
