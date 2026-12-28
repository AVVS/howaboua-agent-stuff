# Live Voice

Voice calls and dictation in Roam using OpenAI, Grok, or Gemini providers.

## Agent tools

- `howaboua__live_voice__settings__status`: Read-only inspection of effective non-secret voice settings (`provider`, `voice`, `dictationMode`, `sendOnFinish`, `recordings`, `customVocabulary`, `vocabulary`, `promptConfigured`, `contextMode`) and passive `call`/`dictation` provider sign-in readiness.
- `howaboua__live_voice__settings__transfer_call`: Moves a caller currently on an active voice call to another session or subagent when they ask.

## Configuration and boundaries

- Live Voice settings (`howaboua.live-voice.settings`) are configured by people in Settings and override from Global down to Project or session.
- Credentials and OAuth sign-ins belong to the connected `ModelProvider` things; `status` never triggers OAuth authorization or exposes secrets.
