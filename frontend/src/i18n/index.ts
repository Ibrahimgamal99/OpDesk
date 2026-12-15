import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './locales/en/translation.json';
import ar from './locales/ar/translation.json';
import es from './locales/es/translation.json';
import pt from './locales/pt/translation.json';
import uk from './locales/uk/translation.json';
import fa from './locales/fa/translation.json';
import tr from './locales/tr/translation.json';
import { cachedBranding, displayName } from '../lib/branding';

const SUPPORTED_LANGUAGES = ['en', 'ar', 'es', 'pt', 'uk', 'fa', 'tr'] as const;
const storedLang = localStorage.getItem('opdesk-lang');
const savedLang = SUPPORTED_LANGUAGES.includes(storedLang as (typeof SUPPORTED_LANGUAGES)[number])
  ? storedLang!
  : 'en';

i18n
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      ar: { translation: ar },
      es: { translation: es },
      pt: { translation: pt },
      uk: { translation: uk },
      fa: { translation: fa },
      tr: { translation: tr },
    },
    lng: savedLang,
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
      // {{brand}} in any string is the product name (Settings -> Branding);
      // BrandingProvider keeps it current.
      defaultVariables: { brand: displayName(cachedBranding()) },
    },
  });

/** Persist language choice and update document direction */
export function setLanguage(lang: string) {
  i18n.changeLanguage(lang);
  localStorage.setItem('opdesk-lang', lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = (lang === 'ar' || lang === 'fa') ? 'rtl' : 'ltr';
}

// Apply direction on load
document.documentElement.lang = savedLang;
document.documentElement.dir = (savedLang === 'ar' || savedLang === 'fa') ? 'rtl' : 'ltr';

export default i18n;
