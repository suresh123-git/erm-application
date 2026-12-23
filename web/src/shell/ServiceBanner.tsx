import { useQueryClient } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { serviceState, useServiceState } from '../api/service-state';
import { Button } from '../ui/Button';
import { Banner } from '../ui/Misc';

/** One banner for service states (UFN-11). It replaces per-screen error messages for problems that aren't the user's. */
export function ServiceBanner() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const s = useServiceState();
  if (!s) return null;
  const critical = s.state === 'key_unavailable' || s.state === 'maintenance';
  return (
    <Banner
      tone={critical ? 'critical' : 'warning'}
      action={
        s.state === 'key_unavailable' ? (
          <Button size="small" onClick={() => serviceState.clear()}>
            {t('service.dismiss')}
          </Button>
        ) : s.state === 'offline' ? null : (
          <Button
            size="small"
            onClick={() => {
              serviceState.clear();
              void qc.refetchQueries({ type: 'active' });
            }}
          >
            {t('service.retry')}
          </Button>
        )
      }
    >
      <Trans i18nKey={`service.${s.state}`} components={{ b: <b /> }} />
    </Banner>
  );
}
