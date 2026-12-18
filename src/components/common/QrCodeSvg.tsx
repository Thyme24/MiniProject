import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  className?: string;
}

/** Renders a standards-compliant QR code for the supplied payload. */
export const QrCodeSvg: React.FC<QrCodeSvgProps> = ({ value, size = 160, className = '' }) => {
  const [source, setSource] = useState('');

  useEffect(() => {
    let active = true;
    setSource('');
    if (value) {
      void QRCode.toDataURL(value, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: size,
        color: { dark: '#0f172a', light: '#ffffff' },
      }).then((dataUrl) => {
        if (active) setSource(dataUrl);
      }).catch(() => {
        if (active) setSource('');
      });
    }
    return () => { active = false; };
  }, [value, size]);

  return (
    <div className={`inline-flex items-center justify-center p-2 bg-white rounded-xl shadow-sm ${className}`}>
      {source ? (
        <img src={source} width={size} height={size} alt={`QR code for ${value}`} />
      ) : (
        <div className="bg-slate-100 animate-pulse rounded" style={{ width: size, height: size }} aria-label="Preparing QR code" />
      )}
    </div>
  );
};
