import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

describe("test workspace isolation", () => {
	it("does not let another suite's setup or teardown remove its files", async () => {
		vi.resetModules()
		const first = await import("./testDir")
		vi.resetModules()
		const second = await import("./testDir")

		try {
			first.setUpTestDir()
			first.addToTestDir([["nested/first.txt", "first suite"]])
			second.setUpTestDir()
			second.addToTestDir([["second.txt", "second suite"]])

			const firstFile = path.join(fileURLToPath(first.TEST_DIR), "nested/first.txt")
			expect(fs.readFileSync(firstFile, "utf8")).toBe("first suite")
			expect(first.TEST_DIR).not.toBe(second.TEST_DIR)

			second.tearDownTestDir()
			expect(fs.readFileSync(firstFile, "utf8")).toBe("first suite")

			first.setUpTestDir()
			expect(fs.existsSync(firstFile)).toBe(false)
		} finally {
			first.tearDownTestDir()
			second.tearDownTestDir()
			vi.resetModules()
		}
	})
})
