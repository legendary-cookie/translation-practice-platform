import { t } from '../../i18n'
export type CloudSettingsDraft = {
  baseUrl: string
  model: string
  apiKey: string
  /** The endpoint origin the key was typed for. The key is only ever used with this origin. */
  apiKeyOrigin?: string
  supportsAudio: boolean
}

function endpointOrigin(baseUrl: string): string | undefined {
  try {
    const origin = new URL(baseUrl.trim()).origin
    return origin === 'null' ? undefined : origin
  } catch {
    return undefined
  }
}

/** Typing a key binds it to the endpoint shown at that moment. */
export function withCloudApiKey(draft: CloudSettingsDraft, apiKey: string): CloudSettingsDraft {
  return { ...draft, apiKey, apiKeyOrigin: endpointOrigin(draft.baseUrl) }
}

/**
 * A key entered for one service must never be sent to another. While the endpoint points at a different
 * origin than the key was entered for (or none), the key is withheld; returning to that origin re-enables it.
 */
export function cloudKeyMatchesEndpoint(draft: CloudSettingsDraft): boolean {
  const origin = endpointOrigin(draft.baseUrl)
  return Boolean(draft.apiKey.trim()) && origin !== undefined && origin === draft.apiKeyOrigin
}

export function CloudSettingsForm({
  value,
  onChange,
}: {
  value: CloudSettingsDraft
  onChange: (value: CloudSettingsDraft) => void
}) {
  return (
    <div className="settings-form" aria-label={t("Cloud evaluation settings")}>
      <label className="field-label" htmlFor="cloud-base-url">{t("OpenAI-compatible endpoint")}<input
          id="cloud-base-url"
          type="url"
          autoComplete="off"
          placeholder={t("https://example.com/v1")}
          value={value.baseUrl}
          onChange={(event) => onChange({ ...value, baseUrl: event.target.value })}
        />
      </label>
      <label className="field-label" htmlFor="cloud-model">{t("Cloud model name")}<input
          id="cloud-model"
          type="text"
          autoComplete="off"
          placeholder={t("translation-evaluator")}
          value={value.model}
          onChange={(event) => onChange({ ...value, model: event.target.value })}
        />
      </label>
      <label className="field-label" htmlFor="cloud-api-key">{t("Session-only API key")}<input
          id="cloud-api-key"
          type="password"
          autoComplete="new-password"
          placeholder={t("Entered only when you choose cloud evaluation")}
          value={value.apiKey}
          onChange={(event) => onChange(withCloudApiKey(value, event.target.value))}
        />
      </label>
      {value.apiKey.trim() && !cloudKeyMatchesEndpoint(value) && <p className="field-help" role="status">{t("This key was entered for a different endpoint and will not be sent. Enter the key again for this endpoint.")}</p>}
      <p className="field-help">{t("The endpoint and model preference are stored locally. The key stays in memory for this tab and is never written to IndexedDB or exported.")}</p>
      <label className="mode-choice" htmlFor="cloud-audio-capable"><input id="cloud-audio-capable" type="checkbox" checked={value.supportsAudio} onChange={(event) => onChange({ ...value, supportsAudio: event.target.checked })} /><span><strong>{t("I verified this endpoint accepts audio input")}</strong><small>{t("Only then can an interpreting task offer a consent preview. The app never sends audio automatically.")}</small></span></label>
    </div>
  )
}
