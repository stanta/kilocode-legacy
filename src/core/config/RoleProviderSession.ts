// kilocode_change - new file
import {
	DEFAULT_MODES,
	getModelId,
	isSecretStateKey,
	modeConfigSchema,
	type ExecutionContext,
	type ModeConfig,
	type ModelRecord,
	type ProviderSettings,
	type RoleBindingMetadata,
	type SessionRuntimeConfig,
	type SessionRuntimeModeBinding,
} from "@roo-code/types"
import { selectRoleAssignment, resolveRoleAssignment, type RoleProfileSource } from "./RoleProviderDefaults"
import type { RoleDefaultsFile } from "../../utils/kilo-config-file"

type Files = { global: RoleDefaultsFile; project: RoleDefaultsFile }
type ProfileSource = RoleProfileSource & { getModeConfigId(mode: string): Promise<string | undefined> }
type Profile = { name: string; settings: ProviderSettings; id?: string }
type Options = {
	files: Files
	context: ExecutionContext
	mode: string
	customModes: ModeConfig[]
	profiles: ProfileSource
	base: Profile
	explicitStart?: Profile
	allowed: (settings: ProviderSettings) => boolean
	freeModel: (settings: ProviderSettings) => Promise<string | undefined>
	/** Optional catalog lookup used only when defaultFreeModel is unavailable. */
	freeCatalog?: (settings: ProviderSettings) => Promise<string | undefined>
	warn: (message: string) => void
}

export function hasRoleDefaults(files: Files): boolean {
	return [files.global, files.project].some(
		(file) =>
			file.status === "invalid" ||
			file.status === "unreadable" ||
			(file.status === "valid" && file.block !== undefined),
	)
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

// Lowest precedence first. Existing organization modes cannot be overridden by file definitions.
export function resolveContextModes(
	files: Files,
	context: ExecutionContext,
	existing: ModeConfig[],
	warn: Options["warn"],
): ModeConfig[] {
	const modes = new Map(existing.map((mode) => [mode.slug, structuredClone(mode)]))
	for (const current of context === "dialogs" ? ["dialogs"] : ["dialogs", context]) {
		for (const scope of ["global", "project"] as const) {
			const file = files[scope]
			if (file.status !== "valid") continue
			const raw = record(record(file.block)?.[current])?.customModes
			if (raw === undefined) continue
			if (!Array.isArray(raw)) {
				warn(`Invalid customModes in ${scope}.${current}`)
				continue
			}
			const seen = new Set<string>()
			for (const entry of raw) {
				const parsed = modeConfigSchema.safeParse(entry)
				if (!parsed.success || seen.has(parsed.data.slug)) {
					warn(`Invalid or duplicate custom mode in ${scope}.${current}`)
					continue
				}
				seen.add(parsed.data.slug)
				if (modes.get(parsed.data.slug)?.source === "organization") continue
				modes.set(parsed.data.slug, { ...parsed.data, source: scope })
			}
		}
	}
	return [...modes.values()]
}

function binding(mode: string, profile: Profile, metadata: RoleBindingMetadata = {}): SessionRuntimeModeBinding {
	const apiConfiguration = structuredClone(profile.settings)
	return {
		mode,
		apiConfigName: profile.name,
		profileId: profile.id,
		apiConfiguration,
		provider: apiConfiguration.apiProvider,
		modelId: getModelId(apiConfiguration) ?? apiConfiguration.vsCodeLmModelSelector?.id,
		toolProtocol: apiConfiguration.toolProtocol,
		updatedAt: Date.now(),
		source: metadata.diagnostic ? "fallback" : "new-session",
		...metadata,
	}
}

export function roleBindingMetadata(binding: SessionRuntimeModeBinding | undefined): RoleBindingMetadata {
	return {
		profileId: binding?.profileId,
		assignmentSource: binding?.assignmentSource,
		diagnostic: binding?.diagnostic,
		blocked: binding?.blocked,
		credentialKeys: binding?.credentialKeys,
	}
}

/** A model is confirmed free only by explicit metadata or zero input/output pricing. */
export function selectConfirmedFreeModel(models: ModelRecord): string | undefined {
	for (const [id, info] of Object.entries(models)) {
		if (info.deprecated || info.supportsNativeTools === false) continue
		if (info.isFree === true || (info.inputPrice === 0 && info.outputPrice === 0)) {
			return id
		}
	}
	return undefined
}

// Never use the ordinary defaultModel as a free fallback.
export async function resolveFreeRoleProfile(
	profiles: RoleProfileSource,
	freeModel: Options["freeModel"],
	allowed: Options["allowed"],
	freeCatalog?: Options["freeCatalog"],
): Promise<Profile | undefined> {
	try {
		const candidates = (await profiles.listConfig()).filter(
			(p) => p.apiProvider === "kilocode" && p.profileType !== "autocomplete",
		)
		const preferred =
			candidates.find((p) => p.name === "default") ?? (candidates.length === 1 ? candidates[0] : undefined)
		const profile = preferred
			? await profiles.resolveProfile(preferred.id ? { id: preferred.id } : { name: preferred.name })
			: undefined
		const settings: ProviderSettings = { apiProvider: "kilocode" }
		if (profile?.apiProvider === "kilocode") {
			settings.kilocodeToken = profile.kilocodeToken
			settings.kilocodeOrganizationId = profile.kilocodeOrganizationId
		}
		let model = await freeModel(settings)
		if (!model?.trim() && freeCatalog) {
			model = await freeCatalog(settings)
		}
		if (!model?.trim()) return undefined
		settings.kilocodeModel = model
		if (!allowed(settings)) return undefined
		return { name: profile?.name ?? "default", id: profile?.id ?? preferred?.id, settings }
	} catch {
		return undefined
	}
}

/** Build the complete in-memory snapshot before a Task can make its first request. */
export async function prepareRoleSession(options: Options): Promise<SessionRuntimeConfig | undefined> {
	if (!hasRoleDefaults(options.files)) return undefined
	const entries = await options.profiles.listConfig()
	const profiles = {
		listConfig: async () => entries,
		resolveProfile: options.profiles.resolveProfile.bind(options.profiles),
	}
	const customModes = resolveContextModes(options.files, options.context, options.customModes, options.warn)
	const roles = new Set([...DEFAULT_MODES.map((m) => m.slug), ...customModes.map((m) => m.slug)])
	if (!roles.has(options.mode)) throw new Error(`Unknown role: ${options.mode}`)
	const base = {
		...options.base,
		id:
			options.base.id ??
			entries.find((p) => p.name === options.base.name && p.apiProvider === options.base.settings.apiProvider)
				?.id,
	}
	const baseBinding = binding(options.mode, base)
	let fallback: Promise<Profile | undefined> | undefined
	const modeBindings: Record<string, SessionRuntimeModeBinding> = Object.create(null)
	for (const mode of roles) {
		const selection = selectRoleAssignment(options.files, options.context, mode)
		if (mode === options.mode && options.explicitStart) {
			const explicit = options.explicitStart
			if (!options.allowed(explicit.settings)) throw new Error("Explicit startup profile is not allowed")
			modeBindings[mode] = binding(mode, explicit, { assignmentSource: "explicit-start" })
			continue
		}
		const result = await resolveRoleAssignment(selection, profiles)
		if (result.status === "resolved" && options.allowed(result.settings)) {
			modeBindings[mode] = binding(
				mode,
				{ name: result.profileName, id: result.profileId, settings: result.settings },
				{ assignmentSource: result.source },
			)
			continue
		}
		if (result.status === "missing") {
			let profile = base
			if (mode !== options.mode) {
				try {
					const id = await options.profiles.getModeConfigId(mode)
					if (id) {
						const { name, id: profileId, ...settings } = await profiles.resolveProfile({ id })
						if (settings.apiProvider && settings.profileType !== "autocomplete")
							profile = { name, id: profileId ?? id, settings }
					}
				} catch {
					options.warn(`Cannot resolve existing profile for role ${mode}; using session default`)
				}
			}
			if (options.allowed(profile.settings)) {
				modeBindings[mode] = binding(mode, profile)
				continue
			}
		}
		const reason = result.status === "invalid" ? result.reason : "Provider/model is not allowed"
		fallback ??= resolveFreeRoleProfile(profiles, options.freeModel, options.allowed, options.freeCatalog)
		const free = await fallback
		modeBindings[mode] = binding(mode, free ?? { name: "default", settings: { apiProvider: "kilocode" } }, {
			assignmentSource: result.status === "missing" ? "legacy-default" : result.source,
			diagnostic: free
				? reason + "; using free model " + getModelId(free.settings)
				: reason + "; no confirmed free model is available",
			blocked: !free,
		})
	}
	const active = modeBindings[options.mode]
	return {
		version: 2,
		executionContext: options.context,
		currentMode: options.mode,
		modeBindings,
		baseBinding,
		customModes,
		activeApiConfigName: active.apiConfigName,
		activeProvider: active.provider,
		activeModelId: active.modelId,
		toolProtocol: active.toolProtocol,
		source: "new-session",
		updatedAt: Date.now(),
	}
}

function isCredential(key: string): boolean {
	return (
		isSecretStateKey(key) ||
		/(?:apiKey|secretKey|token|password|credentials|serviceKey|headers)$/i.test(key) ||
		["awsAccessKey", "fakeAi"].includes(key)
	)
}

function hasSecretValue(value: unknown): boolean {
	return (
		value !== undefined &&
		value !== null &&
		value !== "" &&
		(typeof value !== "object" || Object.keys(value).length > 0)
	)
}

function redactBinding(input: SessionRuntimeModeBinding): SessionRuntimeModeBinding {
	const result = structuredClone(input)
	const credentials = new Set(result.credentialKeys ?? [])
	for (const [key, value] of Object.entries(result.apiConfiguration)) {
		// URLs may embed credentials as userinfo or query parameters. Do not persist such endpoints.
		if (typeof value === "string" && /(?:url|endpoint)$/i.test(key)) {
			try {
				const url = new URL(value)
				if (url.username || url.password || url.search || url.hash) {
					delete (result.apiConfiguration as Record<string, unknown>)[key]
					result.blocked = true
					result.diagnostic = "Saved endpoint contains private connection parameters; select a profile again"
					continue
				}
			} catch {
				/* Non-URL endpoint values are validated by the provider. */
			}
		}
		if (isCredential(key)) {
			if (hasSecretValue(value)) credentials.add(key)
			delete (result.apiConfiguration as Record<string, unknown>)[key]
		}
	}
	result.credentialKeys = [...credentials]
	return result
}

/** The history/IPC-facing snapshot contains no profile API keys or auth headers. */
export function persistedRoleSession(config: SessionRuntimeConfig): SessionRuntimeConfig {
	if (config.version !== 2) return config
	return {
		...structuredClone(config),
		modeBindings: Object.fromEntries(
			Object.entries(config.modeBindings ?? {}).map(([mode, value]) => [mode, redactBinding(value)]),
		),
		baseBinding: config.baseBinding ? redactBinding(config.baseBinding) : undefined,
	}
}

/** Reattach only credentials from the saved profile; never replace the model or model parameters. */
export async function hydrateRoleBinding(
	input: SessionRuntimeModeBinding,
	profiles: RoleProfileSource,
): Promise<SessionRuntimeModeBinding> {
	const result = redactBinding(input)
	if (result.blocked || !result.credentialKeys?.length) return result
	try {
		if (!result.profileId) throw new Error("Missing credential profile")
		const profile = await profiles.resolveProfile({ id: result.profileId })
		if (profile.apiProvider !== result.apiConfiguration.apiProvider) throw new Error("Profile provider changed")
		const saved = result.apiConfiguration as Record<string, unknown>
		const current = profile as Record<string, unknown>
		// Do not send newly loaded credentials to a different endpoint.
		for (const key of new Set([...Object.keys(saved), ...Object.keys(current)])) {
			if (/(?:url|endpoint|organizationId)$/i.test(key) && saved[key] !== current[key]) {
				throw new Error("Profile endpoint or organization changed")
			}
		}
		for (const key of result.credentialKeys) {
			if (!isCredential(key) || !hasSecretValue(current[key])) throw new Error("Credential unavailable")
			saved[key] = structuredClone(current[key])
		}
		return result
	} catch {
		return {
			...result,
			blocked: true,
			diagnostic: "Saved profile credentials are unavailable or the connection changed; select a profile again",
		}
	}
}

export async function hydrateRoleSession(
	config: SessionRuntimeConfig,
	profiles: RoleProfileSource,
): Promise<SessionRuntimeConfig> {
	if (config.version !== 2) return config
	const modeBindings = Object.fromEntries(
		await Promise.all(
			Object.entries(config.modeBindings ?? {}).map(
				async ([mode, value]) => [mode, await hydrateRoleBinding(value, profiles)] as const,
			),
		),
	)
	return {
		...structuredClone(config),
		modeBindings,
		baseBinding: config.baseBinding ? await hydrateRoleBinding(config.baseBinding, profiles) : undefined,
	}
}
