import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { api, messageOf } from '../lib/api';
import {
  builtinLayout, invalidateLayout, LAYOUT_ITEMS, type LayoutItem, type LayoutPage,
} from '../lib/analyticsLayout';
import { Alert, Dropdown, FormField, Loading, Modal, SortableList } from './ui';

interface Scope { scope: 'user' | 'group' | 'default'; scope_id: number; name: string | null }

/**
 * Customize: which sections (or columns) an Analytics page shows, and in what order, for the
 * person themselves, a group they run, or everyone. Only what is shown changes; every figure
 * keeps its formula and scope. Reset removes the saved layout, back to the next level.
 */
export function LayoutCustomizer({ page, onClose }: { page: LayoutPage; onClose: () => void }) {
  const { t } = useTranslation();
  const [scopes, setScopes] = useState<Scope[] | null>(null);
  const [scopeKey, setScopeKey] = useState('');
  const [items, setItems] = useState<LayoutItem[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // The scope whose read is on screen: a slow answer for another scope is dropped.
  const wanted = useRef('');

  const label = (id: string) => {
    const it = LAYOUT_ITEMS[page].find((i) => i.id === id);
    return it ? t(it.key, it.fallback) : id;
  };
  const scopeLabel = (s: Scope) => s.scope === 'user'
    ? t('analytics.layout.forMe', 'Just me')
    : s.scope === 'default'
      ? t('analytics.layout.forEveryone', 'Everyone (default)')
      : t('analytics.layout.forGroup', { defaultValue: 'Group: {{name}}', name: s.name ?? s.scope_id });
  const keyOf = (s: Scope) => `${s.scope}/${s.scope_id}`;

  useEffect(() => {
    api<{ scopes: Scope[] }>('/api/analytics/layouts/scopes')
      .then((d) => {
        setScopes(d.scopes);
        if (d.scopes.length) setScopeKey(keyOf(d.scopes[0]));
      })
      .catch((e) => setMessage({ type: 'error', text: messageOf(e, t('analytics.layout.loadFailed', 'Could not read the layouts.')) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!scopeKey) return;
    wanted.current = scopeKey;
    setItems(null);
    setMessage(null);
    api<{ items: LayoutItem[] | null }>(`/api/analytics/layouts/${scopeKey}/${page}`)
      .then((d) => {
        if (wanted.current !== scopeKey) return;
        setSaved(!!d.items);
        setItems(d.items ?? builtinLayout(page));
      })
      .catch((e) => {
        if (wanted.current !== scopeKey) return;
        setItems(builtinLayout(page));
        setMessage({ type: 'error', text: messageOf(e, t('analytics.layout.loadFailed', 'Could not read the layouts.')) });
      });
  }, [scopeKey, page, t]);

  const save = async () => {
    if (!items) return;
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/analytics/layouts/${scopeKey}/${page}`, { method: 'PUT', body: { items } });
      setSaved(true);
      invalidateLayout(page);
      setMessage({ type: 'success', text: t('analytics.layout.saved', 'Layout saved.') });
    } catch (e) {
      setMessage({ type: 'error', text: messageOf(e, t('analytics.layout.saveFailed', 'Could not save the layout.')) });
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/analytics/layouts/${scopeKey}/${page}`, { method: 'DELETE' });
      setSaved(false);
      setItems(builtinLayout(page));
      invalidateLayout(page);
      setMessage({ type: 'success', text: t('analytics.layout.reset', 'Saved layout removed.') });
    } catch (e) {
      setMessage({ type: 'error', text: messageOf(e, t('analytics.layout.saveFailed', 'Could not save the layout.')) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t('analytics.layout.title', 'Customize this page')}
      icon={<SlidersHorizontal size={16} />}
      footer={
        <>
          <button type="button" className="btn" onClick={reset} disabled={busy || !saved}>
            <RotateCcw size={14} />{t('analytics.layout.resetButton', 'Reset')}
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={busy || !items}>
            {busy ? <Loader2 size={14} className="spinner" /> : <Save size={14} />}
            {t('common.save', 'Save')}
          </button>
        </>
      }
    >
      <div className="u-col u-gap-3">
        <p className="u-text-sm u-fg-secondary">
          {t('analytics.layout.intro', 'Pick what this page shows and in what order. The figures themselves do not change.')}
        </p>
        {scopes && scopes.length > 1 && (
          <FormField label={t('analytics.layout.saveFor', 'Save for')}>
            <Dropdown
              size="md"
              value={scopeKey}
              onChange={setScopeKey}
              ariaLabel={t('analytics.layout.saveFor', 'Save for')}
              options={scopes.map((s) => ({ value: keyOf(s), label: scopeLabel(s) }))}
            />
          </FormField>
        )}
        {!items ? <Loading size="sm" /> : (
          <SortableList
            label={t('analytics.layout.title', 'Customize this page')}
            items={items}
            getKey={(i) => i.id}
            getLabel={(i) => label(i.id)}
            onChange={setItems}
            disabled={busy}
            renderItem={(i) => (
              <label className="u-row u-gap-2 u-pointer">
                <input
                  type="checkbox"
                  checked={i.shown}
                  disabled={busy}
                  onChange={(e) => setItems(items.map((x) => (x.id === i.id ? { ...x, shown: e.target.checked } : x)))}
                />
                <span>{label(i.id)}</span>
              </label>
            )}
          />
        )}
        <Alert tone={message?.type === 'success' ? 'success' : 'error'}>{message?.text}</Alert>
      </div>
    </Modal>
  );
}
