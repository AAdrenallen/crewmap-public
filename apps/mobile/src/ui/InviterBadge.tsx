import { t } from '@crewmap/shared/i18n';
import { useApp } from '../core/store';
import { Badge } from './kit';

/** D137: "Inviter" tag on a crew member who can invite and answer joins (owner-promoted; the owner has its own badge). */
export function InviterBadge({ crew, id }: { crew: string; id: string }) {
  const on = useApp((s) => s.crews.find((c) => c.id === crew)?.inviters.includes(id) ?? false);
  return on ? <Badge tone="accent" label={t('crew.inviter')} /> : null;
}
