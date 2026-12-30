// kilocode_change - new file
import { z } from "zod"
import { modeConfigSchema } from "./mode.js"
import { providerNamesSchema, providerSettingsSchema } from "./provider-settings.js"

export const executionContextSchema = z.enum(["dialogs", "cli", "agents"])
export type ExecutionContext = z.infer<typeof executionContextSchema>

export const roleModelConfigSchema = providerSettingsSchema.pick({
	modelTemperature: true,
	includeMaxTokens: true,
	modelMaxTokens: true,
	enableReasoningEffort: true,
	reasoningEffort: true,
	modelMaxThinkingTokens: true,
	verbosity: true,
	toolProtocol: true,
}).strict()

export const roleProviderAssignmentSchema = z.object({
	provider: providerNamesSchema,
	provideer_profile: z.string().min(1).refine((value) => value.trim().length > 0).optional(),
	model: z.string().min(1).refine((value) => value.trim().length > 0),
	model_config: roleModelConfigSchema.optional(),
}).strict()

export type RoleProviderAssignment = z.infer<typeof roleProviderAssignmentSchema>

export const roleProviderContextSchema = z.object({
	roles: z.record(z.string().regex(/^[a-zA-Z0-9-]+$/), roleProviderAssignmentSchema).optional(),
	customModes: z.array(modeConfigSchema).optional(),
}).strict()

export const roleProviderDefaultsSchema = z.object({
	dialogs: roleProviderContextSchema.optional(),
	cli: roleProviderContextSchema.optional(),
	agents: roleProviderContextSchema.optional(),
}).strict()
