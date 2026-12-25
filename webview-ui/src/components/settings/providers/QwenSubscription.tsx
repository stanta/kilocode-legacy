// kilocode_change - new file
import { useEffect, useState } from "react"
import type { ExtensionMessage, ProviderSettings, QwenSubscriptionStatus } from "@roo-code/types"
import { Button } from "@src/components/ui"
import { vscode } from "@src/utils/vscode"

interface Props {
	apiConfiguration: ProviderSettings
	setApiConfigurationField: (field: "apiModelId", value: string, isUserAction?: boolean) => void
}

export function QwenSubscription({ apiConfiguration, setApiConfigurationField }: Props) {
	const [status, setStatus] = useState<QwenSubscriptionStatus>({ connected: false, phase: "checking" })
	const ids = Object.keys(status.models ?? {})
	useEffect(() => {
		const receive = (event: MessageEvent<ExtensionMessage>) => {
			if (event.data.type === "qwenSubscriptionStatus" && event.data.qwenSubscriptionStatus) {
				setStatus(event.data.qwenSubscriptionStatus)
			}
		}
		window.addEventListener("message", receive)
		vscode.postMessage({ type: "qwenSubscriptionCheck" })
		return () => window.removeEventListener("message", receive)
	}, [])
	const first = ids[0]
	useEffect(() => {
		if (first && !apiConfiguration.apiModelId) setApiConfigurationField("apiModelId", first, false)
	}, [first, apiConfiguration.apiModelId, setApiConfigurationField])
	const waiting = status.phase === "waiting"
	const busy = waiting || status.phase === "checking"
	return (
		<div className="flex flex-col gap-3">
			{status.email && <div>{status.email} · {status.plan}</div>}
			{status.error && <div role="alert">{status.error}</div>}
			{status.phase === "checking" && <div>Checking Qwen account…</div>}
			{waiting && status.device && (
				<div className="flex flex-col gap-2">
					<div>Confirm this code in your browser: <strong>{status.device.userCode}</strong></div>
					<Button onClick={() => vscode.postMessage({ type: "qwenSubscriptionOpenBrowser" })}>Open Qwen</Button>
				</div>
			)}
			<div className="flex flex-wrap gap-2">
				{!status.connected && !busy && <Button onClick={() => {
					setStatus({ connected: false, phase: "waiting" })
					vscode.postMessage({ type: "qwenSubscriptionSignIn" })
				}}>Sign in to Qwen</Button>}
				{waiting && <Button variant="secondary" onClick={() => vscode.postMessage({ type: "qwenSubscriptionCancel" })}>Cancel</Button>}
				{!busy && <Button variant="secondary" onClick={() => vscode.postMessage({ type: "qwenSubscriptionCheck" })}>Check account</Button>}
				{status.connected && !waiting && <Button variant="secondary" onClick={() => vscode.postMessage({ type: "qwenSubscriptionSignOut" })}>Sign out</Button>}
			</div>
			{status.phase === "purchase" && <div>Qwen Plus/Pro subscription required. <Button onClick={() => vscode.postMessage({ type: "qwenSubscriptionOpenPlans" })}>Manage subscription</Button></div>}
			{status.phase === "ready" && ids.length > 0 && (
				<label className="flex flex-col gap-1">
					Model
					<select className="w-full bg-vscode-dropdown-background text-vscode-dropdown-foreground border border-vscode-dropdown-border p-2" value={ids.includes(apiConfiguration.apiModelId ?? "") ? apiConfiguration.apiModelId : ""} onChange={(event) => setApiConfigurationField("apiModelId", event.target.value)}>
						<option value="" disabled>Select an available model</option>
						{ids.map((id) => <option key={id} value={id}>{id}</option>)}
					</select>
				</label>
			)}
		</div>
	)
}
