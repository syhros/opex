/**
 * A QR code drawn as SVG in the page (nothing is sent anywhere). Dark modules on a white
 * tile, since phone cameras read dark-on-light best whatever the theme.
 */
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { cn } from '@/lib/cn';

export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toString(value, { type: 'svg', margin: 2, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } })
      .then((s) => live && setSvg(s))
      .catch(() => live && setSvg(null));
    return () => {
      live = false;
    };
  }, [value]);
  if (!svg) return <div className={cn('size-36 shrink-0 rounded-md bg-white/10', className)} aria-hidden />;
  return (
    <div
      role="img"
      aria-label={label}
      data-testid="qr-code"
      className={cn('size-36 shrink-0 overflow-hidden rounded-md bg-white [&>svg]:size-full', className)}
      // The SVG comes from the qrcode library, built from `value` alone.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
