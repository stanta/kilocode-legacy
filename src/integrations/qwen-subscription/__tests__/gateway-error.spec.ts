// kilocode_change - new file
import { qwenGatewayError } from "../gateway-error"

describe("Qwen subscription gateway errors", () => {
	it("retains quota status, reset time and safe request ID", () => {
		const error = qwenGatewayError(402, { error: { code: "insufficient_quota", quota: { reset_at: 1798185600 }, request_id: "req-123" } })
		expect(error.status).toBe(402)
		expect(error.message).toContain("2026-12-25")
		expect(error.message).toContain("req-123")
	})
	it("does not copy arbitrary server descriptions", () => {
		expect(qwenGatewayError(403, { error: { message: "private token" } }).message).not.toContain("private token")
	})
})
