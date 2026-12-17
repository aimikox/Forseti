import type { GuildMeta, GuildSettings, SettingsSection } from '@forseti/shared';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, enc } from './api';
import { useToast } from './components/Toast';
import { t } from './i18n';

interface GuildContextValue {
  guildId: string;
  meta: GuildMeta | null;
  settings: GuildSettings | null;
  loading: boolean;
  error: string | null;
  reloadMeta(): Promise<void>;
  reloadGuilds(): void;
  saveSection<K extends SettingsSection>(section: K, value: GuildSettings[K]): Promise<boolean>;
}

const GuildContext = createContext<GuildContextValue | null>(null);

const META_REFRESH_MS = 30_000;

export function GuildProvider({ guildId, reloadGuilds, children }: { guildId: string; reloadGuilds(): void; children: ReactNode }) {
  const toast = useToast();
  const [meta, setMeta] = useState<GuildMeta | null>(null);
  const [settings, setSettings] = useState<GuildSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const next = await api.get<GuildMeta>(`/guilds/${enc(guildId)}/meta`);
    // Don't replace unchanged values, otherwise the page re-renders for no reason
    setMeta((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  }, [guildId]);

  const reloadMeta = useCallback(async () => {
    reloadGuilds();
    await refresh().catch((e: Error) => toast.error(e.message));
  }, [refresh, reloadGuilds, toast]);

  useEffect(() => {
    const quiet = () => void refresh().catch(() => undefined);
    const onVisible = () => document.visibilityState === 'visible' && quiet();
    const timer = setInterval(quiet, META_REFRESH_MS);
    window.addEventListener('hashchange', quiet);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('hashchange', quiet);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMeta(null);
    setSettings(null);
    Promise.all([api.get<GuildMeta>(`/guilds/${enc(guildId)}/meta`), api.get<GuildSettings>(`/guilds/${enc(guildId)}/settings`)])
      .then(([m, s]) => {
        if (cancelled) return;
        setMeta(m);
        setSettings(s);
      })
      .catch((e: Error) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [guildId]);

  const saveSection = useCallback(
    async <K extends SettingsSection>(section: K, value: GuildSettings[K]) => {
      try {
        const next = await api.put<GuildSettings>(`/guilds/${enc(guildId)}/settings/${section}`, value);
        setSettings(next);
        toast.success(t('Gespeichert'));
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    [guildId, toast],
  );

  const value = useMemo(
    () => ({ guildId, meta, settings, loading, error, reloadMeta, reloadGuilds, saveSection }),
    [guildId, meta, settings, loading, error, reloadMeta, reloadGuilds, saveSection],
  );
  return <GuildContext.Provider value={value}>{children}</GuildContext.Provider>;
}

export function useGuild(): GuildContextValue {
  const ctx = useContext(GuildContext);
  if (!ctx) throw new Error('useGuild außerhalb von GuildProvider');
  return ctx;
}

export function useSection<K extends SettingsSection>(section: K) {
  const { settings, saveSection } = useGuild();
  const saved = settings?.[section] ?? null;
  const [draft, setDraft] = useState<GuildSettings[K] | null>(saved);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);

  const update = useCallback((patch: Partial<GuildSettings[K]>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
  }, []);

  const save = useCallback(async () => {
    if (!draft) return;
    setSaving(true);
    await saveSection(section, draft);
    setSaving(false);
  }, [draft, saveSection, section]);

  const reset = useCallback(() => setDraft(saved), [saved]);

  return { draft, setDraft, update, dirty, saving, save, reset };
}
