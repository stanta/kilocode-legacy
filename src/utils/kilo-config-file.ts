// kilocode_change - new file
import * as vscode from "vscode"
import * as path from "path"
import os from "os"
import { promises as fs } from "fs"
import z from "zod"

export type KilocodeConfigProject = z.infer<typeof KilocodeConfigProject>
export const KilocodeConfigProject = z.object({
	id: z.string().optional(),
	managedIndexingEnabled: z.boolean().optional(),
	baseBranch: z.string().optional(),
	dialog_sessions_path: z.string().optional(),
})

export const KilocodeConfig = z.object({
	project: KilocodeConfigProject.optional(),
})

export type KilocodeConfig = z.infer<typeof KilocodeConfig>

const KILOCODE_CONFIG_DIR = ".kilocode"
const KILO_CONFIG_DIR = ".kilo"
const CONFIG_FILE_NAME = "config.json"

/**
 * Normalizes a project identifier for consistent tracking.
 * If the project is a git repository URL, extracts the repository name.
 * Otherwise, returns the project ID as-is.
 *
 * @param projectId - The project identifier (could be a URL or plain string)
 * @returns The normalized project ID
 *
 * @example
 * normalizeProjectId('https://github.com/Kilo-Org/handbook.git') // returns 'handbook'
 * normalizeProjectId('git@github.com:Kilo-Org/handbook.git') // returns 'handbook'
 * normalizeProjectId('my-project') // returns 'my-project'
 * normalizeProjectId(undefined) // returns undefined
 */
export function normalizeProjectId(projectId?: KilocodeConfigProject["id"]): string | undefined {
	if (!projectId) {
		return undefined
	}

	// Check if it looks like a git URL (https or ssh)
	// Patterns match with or without .git extension
	const httpsGitPattern = /^https?:\/\/.+\/.+/i
	const sshGitPattern = /^git@.+:.+/i

	if (httpsGitPattern.test(projectId) || sshGitPattern.test(projectId)) {
		// Extract the last path component and remove .git extension if present
		const parts = projectId.split("/")
		const lastPart = parts[parts.length - 1]
		return lastPart.replace(/\.git$/i, "").slice(-100)
	}

	// If it's not a git URL, return as-is
	// only return last 100 characters to avoid issues with very long names
	return projectId.slice(-100)
}

export async function getKilocodeConfig(
	workspaceRoot: string,
	gitRepositoryUrl?: string,
): Promise<KilocodeConfig | null> {
	console.log("getKilocodeConfig", workspaceRoot, gitRepositoryUrl)

	let config = await getKilocodeConfigFile(workspaceRoot)

	if (config?.project?.id) {
		const normalized = normalizeProjectId(config.project.id)
		if (normalized) {
			config.project.id = normalized
		}
	} else if (gitRepositoryUrl) {
		const normalized = normalizeProjectId(gitRepositoryUrl)
		if (normalized) {
			config = config || {}
			config = {
				...config,
				project: {
					...config.project,
					id: normalized,
				},
			}
		}
	}
	return config
}

/**
 * Reads the project configuration from .kilocode/config.json or .kilo/config.json.
 * Note: config.jsonc is not supported to avoid bundling issues.
 *
 * @param workspaceRoot The root path of the workspace
 * @returns The project configuration or undefined if not found or invalid
 */
export async function getKilocodeConfigFile(workspaceRoot: string): Promise<KilocodeConfig | null> {
	for (const configPath of getKilocodeConfigFilePaths(workspaceRoot)) {
		try {
			const content = await fs.readFile(configPath, "utf8")
			const config = KilocodeConfig.parse(JSON.parse(content))
			return config
		} catch (error) {
			// File doesn't exist, can't be read, or is invalid. Try the alias config path next.
		}
	}

	return null
}

export function getKilocodeConfigFilePaths(workspaceRoot: string): string[] {
	// kilocode_change start: support .kilo project config path as an alias for .kilocode
	return [
		path.join(workspaceRoot, KILO_CONFIG_DIR, CONFIG_FILE_NAME),
		path.join(workspaceRoot, KILOCODE_CONFIG_DIR, CONFIG_FILE_NAME),
	]
	// kilocode_change end
}

/**
 * Gets the project ID from configuration file or git repository
 * Priority:
 * 1. .kilocode/config.json (project.id) - normalized
 * 2. Git repository URL (origin remote) - normalized to repo name
 * 3. undefined if neither exists
 *
 * @param workspaceRoot The root path of the workspace
 * @param gitRepositoryUrl Optional git repository URL to use as fallback
 * @returns The normalized project ID or undefined
 */
export async function getProjectId(workspaceRoot: string, gitRepositoryUrl?: string): Promise<string | undefined> {
	// First, try to get project ID from config file
	const config = await getKilocodeConfigFile(workspaceRoot)
	if (config?.project?.id) {
		return normalizeProjectId(config.project.id)
	}

	// Fall back to normalized git repository URL
	return normalizeProjectId(gitRepositoryUrl)
}

/**
 * Gets the project ID for the current VSCode workspace
 * Priority:
 * 1. .kilocode/config.json (project.id) - normalized
 * 2. Git repository URL (origin remote) - normalized to repo name
 * 3. undefined if neither exists
 * @returns The normalized project ID or undefined
 */
export async function getWorkspaceProjectId(gitRepositoryUrl?: string): Promise<string | undefined> {
	const workspaceFolders = vscode.workspace.workspaceFolders
	if (!workspaceFolders || workspaceFolders.length === 0) {
		return undefined
	}

	const workspaceRoot = workspaceFolders[0].uri.fsPath
	return await getProjectId(workspaceRoot, gitRepositoryUrl)
}

// Read separately from project metadata: a malformed role must not discard
// unrelated project settings, and a corrupt primary file must not select an alias.
export type RoleDefaultsFile =
	| { status: "missing" }
	| { status: "valid"; block: unknown; path: string }
	| { status: "invalid"; path: string }
	| { status: "unreadable"; path: string }

export async function readRoleDefaultsFile(paths: string[]): Promise<RoleDefaultsFile> {
	for (const file of paths) {
		let content: string
		try {
			content = await fs.readFile(file, "utf8")
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
			return { status: "unreadable", path: file }
		}
		try {
			const root: unknown = JSON.parse(content)
			if (!root || typeof root !== "object" || Array.isArray(root)) {
				return { status: "invalid", path: file }
			}
			const block = (root as Record<string, unknown>)["default-providers-models"]
			return { status: "valid", block, path: file }
		} catch {
			return { status: "invalid", path: file }
		}
	}
	return { status: "missing" }
}

export async function readRoleDefaultsFiles(workspaceRoot?: string) {
	const [global, project] = await Promise.all([
		readRoleDefaultsFile([path.join(os.homedir(), KILO_CONFIG_DIR, CONFIG_FILE_NAME)]),
		readRoleDefaultsFile(workspaceRoot ? getKilocodeConfigFilePaths(workspaceRoot) : []),
	])
	return { global, project }
}
