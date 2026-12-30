# Role provider and model defaults

Configure `default-providers-models` in `~/.kilo/config.json` or in the workspace at `.kilo/config.json` (legacy alias: `.kilocode/config.json`). Example:

```json
{
  "default-providers-models": {
    "dialogs": {
      "roles": {
        "code": {
          "provider": "openrouter",
          "provideer_profile": "Work",
          "model": "anthropic/claude-sonnet-4.5",
          "model_config": { "modelTemperature": 0.1 }
        }
      }
    },
    "cli": {
      "roles": {
        "architect": {
          "provider": "openrouter",
          "provideer_profile": "Work",
          "model": "anthropic/claude-sonnet-4.5"
        }
      }
    },
    "agents": {
      "roles": {
        "code": {
          "provider": "openrouter",
          "provideer_profile": "Work",
          "model": "anthropic/claude-sonnet-4.5"
        }
      }
    }
  }
}
```

Replace the example IDs with models actually available from your provider. The profile name is deliberately spelled `provideer_profile` to match the agreed config contract. It may be omitted only if a single eligible profile matches the provider. Model settings are optional; credentials and endpoints belong in profiles, not in this file.

For CLI/agents, resolution is project context, global context, project dialogs, global dialogs. A role assignment is replaced as a whole; invalid explicit assignments do not inherit another assignment. Context custom modes use the existing ModeConfig format. Organizational restrictions still apply. A new task snapshots the roles and model settings; edits to JSON do not change existing sessions. Chat model selection updates the active role; settings/profile editors retain their explicit profile-saving behavior.

An invalid assignment selects a confirmed default free Kilo model where available. If no free model is confirmed, inference is blocked rather than silently using a paid model. Existing history is restored without reading new defaults. Isolated Agent Manager processes receive only referenced profiles and a role snapshot. Local agent resume also requires original session history; cross-device role snapshot synchronization is not part of this implementation. The existing Qwen subscription restriction for isolated agents remains. Standalone CLI distributions must use the updated extension host; the external CLI build has not been validated.

Implementation plan: [docs/plans/2026-12-30-role-provider-model-defaults.md](plans/2026-12-30-role-provider-model-defaults.md).
