# Qwen subscription (experimental)

In VS Code, select **Qwen - Subscription** and sign in with your Qwen account. Confirm the displayed device code in your browser. Select a model returned by the account's catalog. Check account after purchasing a subscription. Sign out from the provider settings to remove local credentials.

The existing Qwen Code provider continues to use its original credentials file. The subscription provider uses VS Code SecretStorage and Qwen's subscription gateway. There is no API-key fallback. Subscription and server-side quotas apply. Agent Manager isolated processes are not supported in this initial version. Third-party client registration and live gateway access must be verified with Qwen before public distribution.
