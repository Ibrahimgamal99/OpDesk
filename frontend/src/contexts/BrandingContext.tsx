import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import i18n from '../i18n';
import { applyBranding, cachedBranding, displayName, fetchBranding, type Branding } from '../lib/branding';

/**
 * The branding every screen shows (Settings -> Branding): read once from the public
 * GET /api/branding, so the sign-in page has it too, and replaced in place after an admin
 * saves. Starts from the cache of the last visit, so the first render is already branded.
 */
interface BrandingValue {
  branding: Branding;
  /** The product name to show: the brand name, or the default. */
  name: string;
  /** Puts a just-saved branding on the page without a reload. */
  setBranding: (b: Branding) => void;
}

const BrandingContext = createContext<BrandingValue | null>(null);

function syncI18n(name: string) {
  const vars = (i18n.options.interpolation ??= {}).defaultVariables ??= {};
  if (vars.brand === name) return;
  vars.brand = name;
  // Re-renders every useTranslation() consumer, so "{{brand}}" strings follow the new name.
  if (i18n.isInitialized) void i18n.changeLanguage(i18n.language);
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setState] = useState<Branding>(cachedBranding);

  const setBranding = useCallback((b: Branding) => {
    setState(b);
    applyBranding(b);
    syncI18n(displayName(b));
    // The service worker keeps its own copy for notifications shown with no tab open
    // (public/sw.js): have it refresh. Best-effort; no worker, no harm.
    navigator.serviceWorker?.ready
      .then((reg) => reg.active?.postMessage({ type: 'opdesk:branding-changed' }))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let alive = true;
    // Unreachable server: keep the cached look rather than flashing back to the default.
    fetchBranding().then((b) => { if (alive) setBranding(b); }).catch(() => {});
    return () => { alive = false; };
  }, [setBranding]);

  const value = useMemo(() => ({ branding, name: displayName(branding), setBranding }), [branding, setBranding]);
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

export function useBranding(): BrandingValue {
  const ctx = useContext(BrandingContext);
  if (!ctx) throw new Error('useBranding must be used inside <BrandingProvider>');
  return ctx;
}
