import { configInvalidDetail } from '../../../core/config-invalid'
import { keyChangeRefusal } from '../../../core/key-change-refused'

/** The toast's `why` and `detail` for a refused project open: an unusable
 *  config.yaml, a restored project's signing-key change that could not be
 *  written (Spec 073 FR-039), or anything else. */
export function openFailure(message: string, t: (key: string) => string): { why: string; detail: string } {
  const configFile = configInvalidDetail(message)
  if (configFile) return { why: t('project.openFailedConfigWhy'), detail: configFile }
  const keyChange = keyChangeRefusal(message)
  if (keyChange) return { why: t(`project.openFailedKeyChange.${keyChange}`), detail: message }
  return { why: t('project.openFailedWhy'), detail: message }
}
