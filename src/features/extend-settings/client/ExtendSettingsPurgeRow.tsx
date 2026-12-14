import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '../../session-delete/client/error-text.js'
import {
  BILI_PURGE_DISABLED_CODE, BiliPurgeClientError, type PurgeQueueSnapshot,
} from '../../session-delete/client/purge-queue-client.js'

/** Failed attempts after which the row asks for a manual retry. */
export const PURGE_NOTICE_ATTEMPTS = 5

const CARD_STYLE = {
  border: '0.5px solid var(--dsw-alias-settings-card-stroke)',
  background: 'var(--dsw-alias-settings-card-fill)',
  borderRadius: 'var(--dsw-radius-xl)',
  padding: '12px 14px',
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  color: 'var(--dsw-alias-label-primary)',
} as const

const TITLE_STYLE = {
  fontSize: '14px',
  fontWeight: 500,
  lineHeight: '22px',
} as const

const STATUS_STYLE = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '13px',
  lineHeight: '20px',
} as const

const NOTICE_STYLE = {
  border: '0.5px solid var(--dsw-alias-state-warn-secondary)',
  background: 'var(--dsw-alias-state-warn-tertiary)',
  color: 'var(--dsw-alias-state-warn-primary)',
  borderRadius: 'var(--dsw-radius-md)',
  padding: '8px 12px',
  fontSize: '13px',
  lineHeight: '20px',
} as const

const ERROR_STYLE = {
  color: 'var(--dsw-alias-state-error-primary)',
  fontSize: '13px',
  lineHeight: '20px',
} as const

/** Injected behavior of the purge-queue row: the host hops, bound to fetch. */
export interface ExtendSettingsPurgeInjected {
  readonly loadStatus: () => Promise<PurgeQueueSnapshot>
  readonly retry: () => Promise<PurgeQueueSnapshot>
}

/** Props of the purge-queue row. */
export interface ExtendSettingsPurgeRowProps extends ExtendSettingsPurgeInjected {
  readonly t: Translate
}

/**
 * Extend-settings row: the billion-context cleanup queue with a manual retry,
 * and a notice once queued sessions exceeded the failed-attempt threshold.
 * @param props - host hops and the locale seat.
 * @returns the settings row.
 */
export function ExtendSettingsPurgeRow({ loadStatus, retry, t }: ExtendSettingsPurgeRowProps) {
  const [snapshot, setSnapshot] = useState<PurgeQueueSnapshot | null>(null)
  const [disabled, setDisabled] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)

  const load = async (): Promise<void> => {
    try {
      setSnapshot(await loadStatus())
      setDisabled(false)
      setError(null)
    } catch (failure: unknown) {
      if (failure instanceof BiliPurgeClientError && failure.code === BILI_PURGE_DISABLED_CODE) {
        setDisabled(true)
      } else {
        setError(t('purge.error'))
      }
    }
  }

  useEffect(() => { void load() }, [])

  const retryNow = (): void => {
    setRetrying(true)
    retry()
      .then((next) => { setSnapshot(next); setDisabled(false); setError(null) })
      .catch((failure: unknown) => {
        if (failure instanceof BiliPurgeClientError && failure.code === BILI_PURGE_DISABLED_CODE) {
          setDisabled(true)
        } else {
          setError(t('purge.retryFailed'))
        }
      })
      .finally(() => { setRetrying(false) })
  }

  const entries = snapshot?.entries ?? []
  const running = snapshot?.running === true
  const maxAttempts = entries.reduce((max, entry) => Math.max(max, entry.attempts), 0)
  const failing = entries.filter(entry => entry.attempts > PURGE_NOTICE_ATTEMPTS).length
  const needsManualRetry = maxAttempts > PURGE_NOTICE_ATTEMPTS

  return (
    <div style={CARD_STYLE}>
      <span style={TITLE_STYLE}>{t('purge.title')}</span>
      <span style={STATUS_STYLE}>
        {disabled
          ? t('purge.disabled')
          : running && entries.length > 0
            ? t('purge.running', { n: entries.length })
            : entries.length === 0
              ? t('purge.idle')
              : t('purge.pending', { n: entries.length })}
      </span>
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || retrying || running || (snapshot !== null && entries.length === 0)}
          onClick={retryNow}
        >
          {retrying ? t('purge.retrying') : t('purge.retry')}
        </Button>
      </div>
      {needsManualRetry && !disabled && (
        <div style={NOTICE_STYLE}>
          {t('purge.notice', { count: failing, n: PURGE_NOTICE_ATTEMPTS, max: maxAttempts })}
        </div>
      )}
      {error !== null && <div style={ERROR_STYLE}>{error}</div>}
    </div>
  )
}
