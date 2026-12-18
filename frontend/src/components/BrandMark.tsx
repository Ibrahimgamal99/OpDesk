import { useBranding } from '../contexts/BrandingContext';
import { DEFAULT_LOGO } from '../lib/branding';

/**
 * The brand's square mark: the uploaded logo, or the default NSS mark when none is set.
 * `logoUrl` overrides the saved logo (the Branding page previews an unsaved one); pass null
 * to preview "no logo", which shows the default mark.
 */
export function BrandMark({ className, logoUrl }: { className: string; logoUrl?: string | null }) {
  const { branding } = useBranding();
  const src = (logoUrl !== undefined ? logoUrl : branding.logo_url) || DEFAULT_LOGO;
  return <img className={`${className} brand-mark-img`} src={src} alt="" draggable={false} />;
}
