// kilocode_change - new file
import userEvent from "@testing-library/user-event"

import { ExtensionStateContextProvider } from "@src/context/ExtensionStateContext"
import { TranslationProvider } from "@src/i18n/TranslationContext"
import { fireEvent, render, screen } from "@src/utils/test-utils"

import ApiOptions from "../ApiOptions"

it("localizes the Qwen subscription picker option without changing either Qwen provider ID", async () => {
	const user = userEvent.setup()
	const setApiConfigurationField = vi.fn()
	render(
		<ExtensionStateContextProvider>
			<TranslationProvider>
				<ApiOptions
					uriScheme={undefined}
					apiConfiguration={{ apiProvider: "anthropic" }}
					setApiConfigurationField={setApiConfigurationField}
					errorMessage={undefined}
					setErrorMessage={vi.fn()}
				/>
			</TranslationProvider>
		</ExtensionStateContextProvider>,
	)

	await user.click(screen.getByTestId("provider-select"))
	expect(screen.getByRole("option", { name: "Qwen - Subscription" })).toBeVisible()

	fireEvent(window, new MessageEvent("message", { data: { type: "state", state: { language: "ru" } } }))
	const subscription = await screen.findByRole("option", { name: "Qwen — подписка" })
	expect(screen.queryByRole("option", { name: "Qwen - Subscription" })).not.toBeInTheDocument()
	await user.click(subscription)
	expect(setApiConfigurationField).toHaveBeenLastCalledWith("apiProvider", "qwen-subscription")

	// Locales without a translated label fall back to English.
	fireEvent(window, new MessageEvent("message", { data: { type: "state", state: { language: "de" } } }))
	await user.click(screen.getByTestId("provider-select"))
	await user.click(await screen.findByRole("option", { name: "Qwen - Subscription" }))
	expect(setApiConfigurationField).toHaveBeenLastCalledWith("apiProvider", "qwen-subscription")

	await user.click(screen.getByTestId("provider-select"))
	await user.click(screen.getByRole("option", { name: "Qwen Code" }))
	expect(setApiConfigurationField).toHaveBeenCalledWith("apiProvider", "qwen-code")
})
