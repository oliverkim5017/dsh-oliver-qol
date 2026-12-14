/** Locale namespace of the extend-settings hub. */
export const EXTEND_SETTINGS_NS = 'oliver-qol.extend-settings'

/** Simplified Chinese copy. */
export const zh: Record<string, string> = {
  'nav': '扩展设置',
  'empty': '暂无可用的扩展设置。',
  'purge.title': 'Billion-context 清理队列',
  'purge.idle': '没有待清理的会话。',
  'purge.disabled': '会话删除时的 billion-context 清理已在本插件配置中关闭。',
  'purge.running': '正在清理 {n} 个会话…',
  'purge.pending': '待清理 {n} 个会话；删除的会话会被重试直到清理成功。',
  'purge.retry': '立即重试',
  'purge.retrying': '正在重试…',
  'purge.notice': '有 {count} 个会话已重试超过 {n} 次仍未清理成功（最高 {max} 次），请手动重试。',
  'purge.error': '读取清理队列失败，请查看宿主日志。',
  'purge.retryFailed': '重试清理失败，请查看宿主日志。',
}

/** English copy. */
export const en: Record<string, string> = {
  'nav': 'Extend settings',
  'empty': 'No extended settings are available.',
  'purge.title': 'Billion-context cleanup queue',
  'purge.idle': 'No sessions are waiting for cleanup.',
  'purge.disabled': 'Billion-context cleanup on session delete is turned off in this plugin\'s configuration.',
  'purge.running': 'Cleaning up {n} session(s)…',
  'purge.pending': '{n} session(s) waiting for cleanup; deleted sessions are retried until they purge successfully.',
  'purge.retry': 'Retry now',
  'purge.retrying': 'Retrying…',
  'purge.notice': '{count} session(s) failed more than {n} times (highest {max}); retry manually.',
  'purge.error': 'Reading the cleanup queue failed; check the host logs.',
  'purge.retryFailed': 'Retrying cleanup failed; check the host logs.',
}
