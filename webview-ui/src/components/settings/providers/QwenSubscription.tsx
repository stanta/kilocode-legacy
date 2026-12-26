// kilocode_change - new file
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import type { ProviderSettings, QwenSubscriptionStatus } from "@roo-code/types"
import { useExtensionState } from "@src/context/ExtensionStateContext"
import { filterModels } from "../utils/organizationFilters"
import { Button } from "@src/components/ui"
import { vscode } from "@src/utils/vscode"

interface Props {
	apiConfiguration: ProviderSettings
	setApiConfigurationField: (field: "apiModelId", value: string, isUserAction?: boolean) => void
}

export function QwenSubscription({ apiConfiguration, setApiConfigurationField }: Props) {
	const { t } = useTranslation()
	const { qwenSubscriptionStatus, organizationAllowList } = useExtensionState()
	const status: QwenSubscriptionStatus = qwenSubscriptionStatus ?? { connected: false, phase: "checking" }
	const ids = Object.keys(filterModels(status.models ?? {}, "qwen-subscription", organizationAllowList) ?? {})
	useEffect(() => {
		vscode.postMessage({ type: "qwenSubscriptionCheck" })
	}, [])
	const first = ids[0]
	useEffect(() => {
		if (first && !apiConfiguration.apiModelId) setApiConfigurationField("apiModelId", first, false)
	}, [first, apiConfiguration.apiModelId, setApiConfigurationField])
	const waiting = status.phase === "waiting"
	const busy = waiting || status.phase === "checking"
	const selected = apiConfiguration.apiModelId ?? ""
	return (
		<div className="flex flex-col gap-3">
			{status.email && (
				<div>
					{status.email}
					{status.plan && ` · ${status.plan}`}
				</div>
			)}
			<div role="status">{t(`settings:qwenSubscription.${status.phase}`)}</div>
			{status.phase === "error" && status.error && <div role="alert">{status.error}</div>}
			{status.catalogStale && <div role="status">{t("settings:qwenSubscription.stale")}</div>}
			{waiting && status.device && (
				<div className="flex flex-col gap-2">
					<div>
						{t("settings:qwenSubscription.confirm")} <strong>{status.device.userCode}</strong>
					</div>
					<div className="break-all">{status.device.url}</div>
					<div className="flex gap-2">
						<Button onClick={() => vscode.postMessage({ type: "qwenSubscriptionOpenBrowser" })}>
							{t("settings:qwenSubscription.open")}
						</Button>
						<Button
							variant="secondary"
							onClick={() => vscode.postMessage({ type: "qwenSubscriptionCopyCode" })}>
							{t("settings:qwenSubscription.copy")}
						</Button>
					</div>
				</div>
			)}
			<div className="flex flex-wrap gap-2">
				{!status.connected && !busy && (
					<Button onClick={() => vscode.postMessage({ type: "qwenSubscriptionSignIn" })}>
						{t("settings:qwenSubscription.signIn")}
					</Button>
				)}
				{waiting && (
					<Button variant="secondary" onClick={() => vscode.postMessage({ type: "qwenSubscriptionCancel" })}>
						{t("settings:qwenSubscription.cancel")}
					</Button>
				)}
				{!busy && (
					<Button variant="secondary" onClick={() => vscode.postMessage({ type: "qwenSubscriptionCheck" })}>
						{t("settings:qwenSubscription.check")}
					</Button>
				)}
				{status.connected && !waiting && (
					<Button variant="secondary" onClick={() => vscode.postMessage({ type: "qwenSubscriptionSignOut" })}>
						{t("settings:qwenSubscription.signOut")}
					</Button>
				)}
			</div>
			{status.phase === "purchase" && (
				<Button onClick={() => vscode.postMessage({ type: "qwenSubscriptionOpenPlans" })}>
					{t("settings:qwenSubscription.plans")}
				</Button>
			)}
			{status.phase === "ready" && (
				<label className="flex flex-col gap-1">
					{t("settings:qwenSubscription.model")}
					<select
						className="w-full bg-vscode-dropdown-background text-vscode-dropdown-foreground border border-vscode-dropdown-border p-2"
						value={selected}
						onChange={(event) => setApiConfigurationField("apiModelId", event.target.value)}>
						<option value="" disabled>
							{t("settings:qwenSubscription.select")}
						</option>
						{selected && !ids.includes(selected) && (
							<option value={selected} disabled>
								{t("settings:qwenSubscription.unavailable", { model: selected })}
							</option>
						)}
						{ids.map((id) => (
							<option key={id} value={id}>
								{id}
							</option>
						))}
					</select>
				</label>
			)}
		</div>
	)
}
