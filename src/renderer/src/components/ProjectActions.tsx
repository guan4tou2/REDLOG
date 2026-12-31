import { useI18n } from '../i18n'
import { AnchoredMenu, MENU_ITEM } from './AnchoredMenu'

type Props = {
  trigger: HTMLButtonElement
  onClose: () => void
  onRename: () => void
  /** Spec 073 FR-031: archive, or unarchive when `archived`. */
  archived: boolean
  onArchive: () => void
  /** Spec 073 FR-038. */
  onBackup: () => void
  /** Spec 073 FR-039a. */
  onRecover: () => void
  onDelete: () => void
}

export function ProjectActions({ trigger, onClose, onRename, archived, onArchive, onBackup, onRecover, onDelete }: Props): JSX.Element {
  const { t } = useI18n()
  return (
    <AnchoredMenu trigger={trigger} onClose={onClose}>
      {(run) => <>
        <button type="button" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={() => run(onRename)}>
          {t('project.rename')}<kbd aria-hidden className="text-redlog-text-faint">F2</kbd>
        </button>
        <button type="button" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={() => run(onArchive)}>
          {t(archived ? 'project.unarchive' : 'project.archive')}
        </button>
        <button type="button" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={() => run(onBackup)}>
          {t('project.backup')}
        </button>
        <button type="button" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={() => run(onRecover)}>
          {t('project.recover')}
        </button>
        <button type="button" role="menuitem" tabIndex={-1} className={MENU_ITEM} onClick={() => run(onDelete)}>
          {t('project.delete')}
        </button>
      </>}
    </AnchoredMenu>
  )
}
