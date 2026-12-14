import type { ClientServices } from '../../../client/context.js'
import { EXTEND_SETTINGS_ITEM_SLOT } from '../../../shared/extend-settings.js'
import { requestPurgeRetry, requestPurgeStatus } from '../../session-delete/client/purge-queue-client.js'
import { ExtendSettingsSection } from './ExtendSettingsSection.js'
import { ExtendSettingsPurgeRow } from './ExtendSettingsPurgeRow.js'
import { en, EXTEND_SETTINGS_NS, zh } from './locales.js'

/** Section id of the extend-settings tab in the settings navigation. */
const SECTION_ID = 'oliver-qol-extend-settings'
/** Navigation position; last after the shipped sections (general 0, models 10, plugins 15). */
const SECTION_ORDER = 100
/** Item id of the billion-context cleanup queue row. */
const PURGE_ROW_ID = 'billion-context-purge'

/**
 * Register the extend-settings hub: the settings tab and the item slot every
 * setting-row feature contributes into. The hub itself carries the
 * billion-context cleanup row, the only extended setting shipped so far.
 * @param services - guarded client services.
 */
export function registerExtendSettingsClient(services: ClientServices): void {
  const { slots, locale, effect } = services
  const t = locale.bind(EXTEND_SETTINGS_NS)
  effect(() => locale.register(EXTEND_SETTINGS_NS, { zh, en }), 'oliver-qol: extend-settings locale')
  slots.inject('settings.section', function* () {
    yield slots.register({
      name: 'settings.section',
      id: SECTION_ID,
      order: SECTION_ORDER,
      label: () => t('nav'),
      locale: EXTEND_SETTINGS_NS,
      children: { [EXTEND_SETTINGS_ITEM_SLOT]: { kind: 'list', scope: 'root' } },
    }, ExtendSettingsSection)
  })
  slots.inject(EXTEND_SETTINGS_ITEM_SLOT, function* () {
    yield slots.register({
      name: EXTEND_SETTINGS_ITEM_SLOT,
      id: PURGE_ROW_ID,
      locale: EXTEND_SETTINGS_NS,
      inject: () => ({
        loadStatus: () => requestPurgeStatus((input, init) => fetch(input, init)),
        retry: () => requestPurgeRetry((input, init) => fetch(input, init)),
      }),
    }, ExtendSettingsPurgeRow)
  })
}
