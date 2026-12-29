// kilocode_change - new file
import { promises as fs } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as vscode from "vscode"
import { openAiCodexDefaultModelId, qwenCodeDefaultModelId, qwenSubscriptionModelInfo } from "@roo-code/types"

import { buildApiHandler } from "../../../api"
import { OpenAiCodexHandler } from "../../../api/providers/openai-codex"
import { QwenCodeHandler } from "../../../api/providers/qwen-code"
import { QwenSubscriptionHandler } from "../../../api/providers/qwen-subscription"
import { OPENAI_CODEX_CREDENTIALS_KEY } from "../../../integrations/openai-codex/oauth"
import {
	QWEN_SUBSCRIPTION_CREDENTIALS_KEY,
	qwenSubscriptionOAuthManager,
} from "../../../integrations/qwen-subscription/oauth"
import { getQwenSubscriptionModels } from "../../../integrations/qwen-subscription/models"
import { singleCompletionHandler } from "../../../utils/single-completion-handler"
import type { ContextProxy } from "../ContextProxy"
import type { CustomModesManager } from "../CustomModesManager"
import { exportSettings, importSettingsFromPath } from "../importExport"
import { ProviderSettingsManager } from "../ProviderSettingsManager"

vi.mock("vscode", async (importOriginal) => ({
	...(await importOriginal<typeof import("vscode")>()),
	window: {
		...(await importOriginal<typeof import("vscode")>()).window,
		showSaveDialog: vi.fn(),
	},
}))

vi.mock("../../../integrations/qwen-subscription/models", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../integrations/qwen-subscription/models")>()),
	getQwenSubscriptionModels: vi.fn(),
}))

const profile = {
	id: "test-subscription",
	apiProvider: "qwen-subscription",
	apiModelId: "qwen3.8-flash",
	modelTemperature: 0.35,
	modelMaxTokens: 8123,
	modelMaxThinkingTokens: 2345,
	enableReasoningEffort: true,
	reasoningEffort: "high",
} as const

function profileStore() {
	const data = new Map<string, string>()
	const secrets = {
		get: vi.fn(async (key: string) => data.get(key)),
		store: vi.fn(async (key: string, value: string) => {
			data.set(key, value)
		}),
	}
	const context = { secrets, globalState: { get: vi.fn(), update: vi.fn() } } as unknown as vscode.ExtensionContext
	return { context, data, secrets }
}

describe("Qwen subscription profile and API routing", () => {
	const fetchMock = vi.fn<typeof fetch>()

	beforeEach(() => {
		fetchMock.mockReset().mockRejectedValue(new Error("Unexpected fetch in profile test"))
		vi.stubGlobal("fetch", fetchMock)
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	it("saves, reloads, exports and imports model settings without OAuth or CLI credentials", async () => {
		const directory = await fs.mkdtemp(join(tmpdir(), "qwen-profile-test-"))
		try {
			const file = join(directory, "settings.json")
			vi.spyOn(vscode.window, "showSaveDialog").mockResolvedValue(vscode.Uri.file(file))
			const fileRead = vi.spyOn(fs, "readFile")
			const source = profileStore()
			const manager = new ProviderSettingsManager(source.context)
			await manager.initialize()
			const qwenAccess = "synthetic-profile-access"
			const qwenRefresh = "synthetic-profile-refresh"
			const codexToken = "synthetic-codex-token"
			const cliPath = join(directory, "unused-cli-creds.json")
			source.data.set(
				QWEN_SUBSCRIPTION_CREDENTIALS_KEY,
				JSON.stringify({ access_token: qwenAccess, refresh_token: qwenRefresh }),
			)
			source.data.set(OPENAI_CODEX_CREDENTIALS_KEY, codexToken)
			const editedSettings = {
				...profile,
				access_token: qwenAccess,
				refresh_token: qwenRefresh,
				qwenCodeOauthPath: cliPath,
				openAiApiKey: "synthetic-api-key",
			}
			await manager.saveConfig("Subscription", editedSettings)
			await manager.activateProfile({ name: "Subscription" })

			const reloaded = new ProviderSettingsManager(source.context)
			await reloaded.initialize()
			const savedId = (await reloaded.getProfile({ name: "Subscription" })).id
			expect(savedId).toEqual(expect.any(String))
			const { id: _generatedId, ...settings } = profile
			expect(await reloaded.getProfile({ id: savedId as string })).toEqual({
				name: "Subscription",
				...settings,
				id: savedId,
			})
			const contextProxy = {
				export: async () => ({}),
				setValues: vi.fn(),
				setValue: vi.fn(),
				setProviderSettings: vi.fn(),
			} as unknown as ContextProxy
			await exportSettings({ providerSettingsManager: reloaded, contextProxy })
			const exported = await fs.readFile(file, "utf8")
			const { providerProfiles } = JSON.parse(exported)
			expect(providerProfiles.currentApiConfigName).toBe("Subscription")
			expect(providerProfiles.apiConfigs.Subscription).toEqual({ ...settings, id: savedId })
			for (const secret of [qwenAccess, qwenRefresh, codexToken, "synthetic-api-key", "unused-cli-creds.json"]) {
				expect(exported).not.toContain(secret)
			}

			const target = profileStore()
			const restored = new ProviderSettingsManager(target.context)
			await restored.initialize()
			const result = await importSettingsFromPath(file, {
				providerSettingsManager: restored,
				contextProxy,
				customModesManager: {} as CustomModesManager,
			})
			expect(result.success).toBe(true)
			expect(await restored.getProfile({ name: "Subscription" })).toEqual({
				name: "Subscription",
				...settings,
				id: savedId,
			})
			for (const key of [QWEN_SUBSCRIPTION_CREDENTIALS_KEY, OPENAI_CODEX_CREDENTIALS_KEY]) {
				expect(source.secrets.get).not.toHaveBeenCalledWith(key)
				expect(target.data.has(key)).toBe(false)
			}
			expect(fileRead.mock.calls.map(([path]) => path)).toEqual([file, file])
			expect(fetchMock.mock.calls.some(([url]) => String(url).includes("qwen"))).toBe(false)
			for (const [, init] of fetchMock.mock.calls) {
				expect(new Headers(init?.headers).get("authorization")).toBeNull()
			}
		} finally {
			await fs.rm(directory, { recursive: true, force: true })
		}
	})

	it("routes normal generation and auxiliary single completion to the subscription gateway", async () => {
		const access = { token: "synthetic-route-token", revision: "synthetic-route-session" }
		vi.spyOn(qwenSubscriptionOAuthManager, "getAccess").mockResolvedValue(access)
		vi.spyOn(qwenSubscriptionOAuthManager, "assertCurrent").mockResolvedValue(undefined)
		vi.mocked(getQwenSubscriptionModels).mockResolvedValue({
			access,
			models: { [profile.apiModelId]: qwenSubscriptionModelInfo(profile.apiModelId) },
		})
		fetchMock.mockImplementation(
			async () =>
				new Response(
					'data: {"choices":[{"delta":{"content":"synthetic response"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
					{ headers: { "content-type": "text/event-stream" } },
				),
		)

		const handler = buildApiHandler(profile)
		expect(handler).toBeInstanceOf(QwenSubscriptionHandler)
		expect(handler.getModel().id).toBe(profile.apiModelId)
		const chunks = []
		for await (const chunk of handler.createMessage("system", [{ role: "user", content: "regular prompt" }])) {
			chunks.push(chunk)
		}
		expect(chunks).toContainEqual({ type: "text", text: "synthetic response" })
		await expect(singleCompletionHandler(profile, "auxiliary prompt")).resolves.toBe("synthetic response")
		expect(
			fetchMock.mock.calls.map(([url, init]) => ({
				url,
				authorization: new Headers(init?.headers).get("authorization"),
				body: JSON.parse(init?.body as string),
			})),
		).toEqual(
			["regular prompt", "auxiliary prompt"].map((content) => ({
				url: "https://api.qwen.ai/compatible-mode/v1/chat/completions",
				authorization: `Bearer ${access.token}`,
				body: expect.objectContaining({
					model: profile.apiModelId,
					thinking_budget: profile.modelMaxThinkingTokens,
					max_tokens: profile.modelMaxTokens,
					messages: expect.arrayContaining([{ role: "user", content }]),
				}),
			})),
		)
	})

	it("still resolves the distinct Qwen Code and OpenAI Codex handlers without authenticating", () => {
		const qwenCode = buildApiHandler({ apiProvider: "qwen-code" })
		const codex = buildApiHandler({ apiProvider: "openai-codex" })
		expect(qwenCode).toBeInstanceOf(QwenCodeHandler)
		expect(qwenCode.getModel().id).toBe(qwenCodeDefaultModelId)
		expect(codex).toBeInstanceOf(OpenAiCodexHandler)
		expect(codex.getModel().id).toBe(openAiCodexDefaultModelId)
		expect(fetchMock).not.toHaveBeenCalled()
	})
})
