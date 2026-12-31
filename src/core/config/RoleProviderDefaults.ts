// kilocode_change - new file
import {
	roleProviderAssignmentSchema,
	MODELS_BY_PROVIDER,
	isDynamicProvider,
	isLocalProvider,
	withModelId,
	type ExecutionContext,
	type ProviderSettings,
	type ProviderSettingsEntry,
	type RoleProviderAssignment,
} from "@roo-code/types"
import type { RoleDefaultsFile } from "../../utils/kilo-config-file"

type Files = { global: RoleDefaultsFile; project: RoleDefaultsFile }
type Scope = "global" | "project"
export type AssignmentSelection =
	| { status: "missing" }
	| { status: "invalid"; source: string; reason: string }
	| { status: "valid"; source: string; assignment: RoleProviderAssignment }

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value)
}

function own(value: Record<string, unknown>, key: string): unknown {
	return Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined
}

function selectLayer(
	file: RoleDefaultsFile,
	context: ExecutionContext,
	role: string,
	scope: Scope,
): AssignmentSelection {
	const source = `${scope}.${context}.${role}`
	const invalid = (reason: string): AssignmentSelection => ({ status: "invalid", source, reason })
	if (file.status === "missing") return { status: "missing" }
	if (file.status === "unreadable") return invalid("Cannot read configuration: " + file.path)
	if (file.status === "invalid") return invalid("Invalid configuration: " + file.path)
	if (file.block === undefined) return { status: "missing" }
	if (!isRecord(file.block)) return invalid("Invalid default-providers-models block")
	// Validate only the selected context. A malformed agents section must not
	// invalidate a valid dialogs assignment in the same file.
	const section = own(file.block, context)
	if (section === undefined) return { status: "missing" }
	if (!isRecord(section)) return invalid("Invalid execution context")
	if (Object.keys(section).some((key) => !["roles", "customModes"].includes(key))) {
		return invalid("Unknown execution context field")
	}
	const roles = own(section, "roles")
	if (roles === undefined) return { status: "missing" }
	if (!isRecord(roles)) return invalid("Invalid roles map")
	const value = own(roles, role)
	if (value === undefined) return { status: "missing" }
	const parsed = roleProviderAssignmentSchema.safeParse(value)
	if (!parsed.success) {
		// Avoid echoing raw values: malformed input may contain credentials.
		return invalid(
			"Invalid assignment fields: " +
				parsed.error.issues.map((issue) => issue.path.join(".") || "assignment").join(", "),
		)
	}
	return { status: "valid", source, assignment: parsed.data }
}

export function selectRoleAssignment(files: Files, context: ExecutionContext, role: string): AssignmentSelection {
	const contexts: ExecutionContext[] = context === "dialogs" ? ["dialogs"] : [context, "dialogs"]
	for (const current of contexts) {
		for (const scope of ["project", "global"] as const) {
			const selection = selectLayer(files[scope], current, role, scope)
			if (selection.status !== "missing") return selection
		}
	}
	return { status: "missing" }
}

export interface RoleProfileSource {
	listConfig(): Promise<ProviderSettingsEntry[]>
	resolveProfile(args: { id: string } | { name: string }): Promise<ProviderSettings & { id?: string; name: string }>
}

export type ResolvedRoleAssignment =
	| Extract<AssignmentSelection, { status: "missing" | "invalid" }>
	| { status: "resolved"; source: string; profileId: string; profileName: string; settings: ProviderSettings }

// No profile activation or writes. A caller owns the session snapshot and fallback policy.
export async function resolveRoleAssignment(
	selection: AssignmentSelection,
	profiles: RoleProfileSource,
): Promise<ResolvedRoleAssignment> {
	if (selection.status !== "valid") return selection
	const { assignment, source } = selection
	const invalid = (reason: string): ResolvedRoleAssignment => ({ status: "invalid", source, reason })
	try {
		const candidates = (await profiles.listConfig()).filter(
			(profile) =>
				profile.apiProvider === assignment.provider &&
				profile.profileType !== "autocomplete" &&
				(assignment.provideer_profile === undefined || profile.name === assignment.provideer_profile),
		)
		if (candidates.length !== 1) {
			return invalid(
				candidates.length ? "Multiple profiles; specify provideer_profile" : "No matching chat profile",
			)
		}
		const candidate = candidates[0]
		const { name, id, ...settings } = await profiles.resolveProfile(
			candidate.id ? { id: candidate.id } : { name: candidate.name },
		)
		if (settings.apiProvider !== assignment.provider || settings.profileType === "autocomplete") {
			return invalid("Profile provider or type does not match assignment")
		}
		const supported = MODELS_BY_PROVIDER[assignment.provider as keyof typeof MODELS_BY_PROVIDER]?.models
		if (
			supported?.length &&
			!isDynamicProvider(assignment.provider) &&
			!isLocalProvider(assignment.provider) &&
			assignment.provider !== "vscode-lm" &&
			!supported.includes(assignment.model)
		) {
			return invalid("Model is not supported by this provider")
		}
		if (assignment.provider === "vscode-lm") {
			if (settings.vsCodeLmModelSelector?.id !== assignment.model)
				return invalid("VS Code LM requires an exact saved model selector")
			return {
				status: "resolved",
				source,
				profileId: id ?? candidate.id,
				profileName: name,
				settings: { ...structuredClone(settings), ...assignment.model_config },
			}
		}
		if (assignment.provider === "virtual-quota-fallback")
			return invalid("Virtual quota profiles cannot guarantee a single model")
		const override = withModelId(structuredClone(settings), assignment.model)
		if (!override.ok) return invalid("Provider does not support requested model override")
		return {
			status: "resolved",
			source,
			profileId: id ?? candidate.id,
			profileName: name,
			settings: { ...override.settings, ...assignment.model_config },
		}
	} catch {
		return invalid("Unable to resolve provider profile")
	}
}
