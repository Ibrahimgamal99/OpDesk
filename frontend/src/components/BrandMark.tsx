import { Radio } from 'lucide-react';
import { useBranding } from '../contexts/BrandingContext';

/**
 * The brand's square mark: the uploaded logo, or the default radio tile when none is set.
 * `logoUrl` overrides the saved logo (the Branding page previews an unsaved one); pass null
 * to preview "no logo".
 */
export function BrandMark({ className, logoUrl }: { className: string; logoUrl?: string | null }) {
  const { branding } = useBranding();
  const src = logoUrl !== undefined ? logoUrl : branding.logo_url;
  if (src) return <img className={`${className} brand-mark-img`} src={src} alt="" draggable={false} />;
  return <div className={className}><Radio size={16} aria-hidden /></div>;
}
