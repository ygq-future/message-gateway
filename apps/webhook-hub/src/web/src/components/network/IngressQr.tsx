import { useMemo } from 'react';
import { encode } from 'uqr';
import { Button, Dialog, useI18n } from '@mg/ui';

export interface IngressQrProps {
  value: string;
  className?: string;
}

/** Offline QR renderer: one path over the module matrix, always dark-on-white for scanning. */
export function IngressQr({ value, className }: IngressQrProps) {
  const { t } = useI18n();
  const matrix = useMemo(() => {
    try {
      return encode(value, { ecc: 'M', border: 2 });
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) {
    return <p className="text-xs text-danger">{t('hub.network.qrUnavailable')}</p>;
  }

  const path = matrix.data
    .map((row, y) =>
      row.map((dark, x) => (dark ? `M${String(x)} ${String(y)}h1v1h-1z` : '')).join(''),
    )
    .join('');

  return (
    <div className={className}>
      <svg
        viewBox={`0 0 ${String(matrix.size)} ${String(matrix.size)}`}
        role="img"
        aria-label={t('hub.network.qrAlt', { url: value })}
        shapeRendering="crispEdges"
        className="size-48 rounded-md"
        style={{ backgroundColor: 'white' }}
      >
        <rect width={matrix.size} height={matrix.size} fill="white" />
        <path d={path} fill="black" />
      </svg>
    </div>
  );
}

export interface IngressQrDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string;
  title: string;
}

export function IngressQrDialog({ open, onOpenChange, url, title }: IngressQrDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={t('hub.network.qrDescription')}
      size="sm"
      footer={
        <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
          {t('common.action.close')}
        </Button>
      }
    >
      <div className="flex flex-col items-center gap-3">
        <IngressQr value={url} />
        <span className="max-w-full font-mono text-xs break-all text-fg-muted">{url}</span>
      </div>
    </Dialog>
  );
}
