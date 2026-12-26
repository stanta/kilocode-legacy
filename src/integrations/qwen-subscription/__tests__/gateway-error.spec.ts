// kilocode_change - new file
import { qwenGatewayError } from "../gateway-error"

describe("Qwen subscription gateway errors", () => {
	it("retains quota status, reset time and safe request ID", () => {
		const error = qwenGatewayError(402, {
			error: { code: "insufficient_quota", quota: { reset_at: 1798185600 }, request_id: "req-123" },
		})
		expect(error.status).toBe(402)
		expect(error.message).toContain("2026-12-25")
		expect(error.message).toContain("req-123")
	})
	it("does not copy arbitrary server descriptions", () => {
		expect(qwenGatewayError(403, { error: { message: "private token" } }).message).not.toContain("private token")
	})
	it("retains safe gateway messages without reflecting credentials", () => {
		expect(qwenGatewayError(503, { message: "Service unavailable" }).message).toContain(
			"Server: Service unavailable",
		)
		expect(qwenGatewayError(429, { message: "Rate limit exceeded bearer secret" }).message).not.toContain("secret")
	})
	it("preserves Retry-After while sanitizing untrusted codes and identifiers", () => {
		const error = qwenGatewayError(
			429,
			{ error: { code: "bad code<script>", request_id: "bad id<script>" } },
			new Headers({ "Retry-After": "3", "x-request-id": "bad id<script>" }),
		)
		expect(error.status).toBe(429)
		expect(error.code).toBe("gateway_error")
		expect(error.retryAfterMs).toBe(3000)
		expect(error.message).toContain("Qwen rate limit reached. Try again later.")
	})
})
