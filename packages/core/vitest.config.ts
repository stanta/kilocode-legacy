import { defineConfig } from "vitest/config"

export default defineConfig({
	test: {
		globals: true,
		environment: "node",
		watch: false,
		maxWorkers: 4, // kilocode_change: leave capacity for compiler subprocesses and other suites
	},
})
