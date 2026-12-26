# Qwen subscription (experimental)

Kilo Code offers two separate Qwen providers in VS Code:

- **Qwen - Subscription** signs in to your Qwen account from Kilo Code settings and uses Qwen's subscription gateway. It does not require the Qwen Code CLI or an API key.
- **Qwen Code** still uses OAuth credentials created by the Qwen Code CLI. **Qwen - Subscription** never reads or imports those credentials, even if you're already signed in to the CLI.

## Sign in and select a model

1. In the Kilo Code sidebar, open **Settings** and select **Qwen - Subscription** as the **API Provider**.
2. Click **Sign in to Qwen**. Kilo Code displays a user code and tries to open the Qwen verification page. Sign in with the account you want to use, then confirm the displayed code. If the browser doesn't open, click **Open Qwen** or open the displayed URL manually in a browser you can access, such as your local browser when using a remote VS Code window. Use **Copy code** if the page asks you to enter the code. No localhost callback or port forwarding is required.
3. Return to Kilo Code and verify that the displayed email and plan match your intended account. The experimental provider recognizes Plus and Pro. If it asks for a subscription, use **Manage subscription**. After purchasing or changing a plan, click **Check subscription** to recheck the account and reload its model catalog.
4. Choose a model from **Model**. If no model is saved, Kilo Code selects the first available catalog model. If your saved model is removed from the catalog, it stays selected and is marked **(unavailable)**; choose another model before chatting. Kilo Code does not replace it automatically.

## Troubleshooting

- **Sign-in stalls or the code expires:** Click **Cancel** if sign-in is still waiting, then click **Sign in to Qwen** again for a new code. If Kilo Code reports expired authorization, sign in again.
- **Account check fails or the catalog is stale:** Retry with **Check subscription** after checking your connection. The message **The model catalog is temporarily unavailable; showing previously loaded models.** means a temporary failure left Kilo Code showing the last catalog for the current session, not a fresh list of available models.
- **Access denied (403):** Check that the signed-in account has the intended plan and that the selected model is available. If those look right, the gateway may still deny access.
- **Quota exhausted (402) or rate limited (429):** Qwen enforces subscription quotas and server-side rate limits. Check your plan and wait for the credit reset time if one is shown. For a rate limit, wait before retrying.
- **Reporting an error:** If Kilo Code displays a **Request ID**, share it and the visible error summary with support. Do not share user codes, full verification URLs, tokens, or raw request or response logs.

## Sign out and account limits

Use **Sign out** in the provider settings to clear the saved subscription session and cached catalog. Kilo Code also attempts to revoke the session with Qwen; local sign-out still applies if remote revocation fails. This does not sign you out of the Qwen Code CLI or your browser.

There is one Qwen subscription account per VS Code profile, not one per workspace or Kilo Code provider configuration. To switch accounts, sign out, then sign in with the intended account in your browser. Isolated Agent Manager processes do not support this provider. Use the Kilo Code sidebar instead. There is no fallback to **Qwen Code**, another provider, or an API key.

## Developer contract and release conditions

The implementation targets the contract from [QwenLM/qwen-code v1.0.0-preview (pinned commit)](https://github.com/QwenLM/qwen-code/commit/493e010e447c623ccc7e82a161ad44dc876effea). The pin is a reference, not evidence of approval or live compatibility.

| Surface                                             | Contract                                                                                                                                                                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OAuth at `https://auth.qwen.ai/api/oauth/`          | `POST device/code` requests `model:invoke profile:read`; `POST token` exchanges the device code and refreshes the session; `POST revoke` attempts revocation; `GET userinfo` checks the account and plan. |
| Browser at `https://chat.qwen.ai`                   | Authorization uses `/authorize` with `client=plugin`, `entry=qwen_code`, and `paywallScene=plugin`. The extension polls for authorization; there is no localhost listener.                                |
| Gateway at `https://api.qwen.ai/compatible-mode/v1` | `GET /models` loads the account catalog; `POST /chat/completions` sends chat requests. Both use an OAuth bearer token, not an API key.                                                                    |

The [VS Code extension host owns token refresh](../../../src/integrations/qwen-subscription/oauth.ts). It keeps the session in VS Code SecretStorage and uses a filesystem lock in shared extension global storage to serialize refresh and session writes across windows on the same host that share that storage. The lock lets a second window reread rotated tokens rather than reuse an old refresh token.

**Before public release**, confirm with Qwen that the `userinfo.member_type` values `plus` and `pro` map to eligible Qwen Plus and Pro accounts, that Kilo Code may use the `qwen-code-cli` client ID as a third party (or has an approved replacement registration), and that the authorized client can access the live subscription gateway. These conditions are unconfirmed.

### Manual acceptance checklist (not yet executed)

- [ ] Start with a clean VS Code profile. Sign in from **Qwen - Subscription** and confirm the intended account and plan.
- [ ] Load the catalog, select an available model, and verify that a chat response streams in the Kilo Code sidebar.
- [ ] With a model that supports native tools, trigger a harmless tool call and verify that the model receives the actual tool result and uses it in its reply.
- [ ] Restart VS Code and verify that chat works without signing in again.
- [ ] Open two windows on the same host and profile. At token expiry, make requests from both windows and verify that refresh rotates the tokens once and both windows can continue chatting without signing in again.
- [ ] Sign out in one window and verify that neither window can start a new subscription chat. Sign in again, reload the catalog, and verify that chat works.
