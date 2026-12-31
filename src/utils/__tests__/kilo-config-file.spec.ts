// kilocode_change - new file
import { mkdtemp, mkdir, writeFile, rm } from "fs/promises"
import os from "os"
import path from "path"
import { afterEach, describe, expect, it } from "vitest"
import { readRoleDefaultsFile } from "../kilo-config-file"

const dirs: string[] = []

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("role defaults file reader", () => {
	it("distinguishes missing, malformed, and unreadable files", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-role-defaults-"))
		dirs.push(dir)
		const missing = path.join(dir, "missing.json")
		const malformed = path.join(dir, "malformed.json")
		const unreadable = path.join(dir, "unreadable")
		await writeFile(malformed, "{not-json")
		await mkdir(unreadable)

		expect(await readRoleDefaultsFile([missing])).toEqual({ status: "missing" })
		expect(await readRoleDefaultsFile([malformed])).toEqual({ status: "invalid", path: malformed })
		expect(await readRoleDefaultsFile([unreadable])).toEqual({ status: "unreadable", path: unreadable })
	})

	it("does not fall back to an alias when the primary file is malformed", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-role-defaults-"))
		dirs.push(dir)
		const primary = path.join(dir, "primary.json")
		const alias = path.join(dir, "alias.json")
		await writeFile(primary, "{not-json")
		await writeFile(alias, JSON.stringify({ "default-providers-models": {} }))

		expect(await readRoleDefaultsFile([primary, alias])).toEqual({ status: "invalid", path: primary })
	})
})
