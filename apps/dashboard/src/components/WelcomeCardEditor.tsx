import type { WelcomeCardConfig } from '@forseti/shared';
import { ImageUp, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, enc } from '../api';
import { t } from '../i18n';
import { ColorPicker } from './pickers';
import { useToast } from './Toast';
import { Button, Field, Grid, Tabs, TextInput } from './ui';

const MAX_UPLOAD = 8 * 1024 * 1024;

export function WelcomeCardEditor({
  guildId,
  value,
  onChange,
}: {
  guildId: string;
  value: WelcomeCardConfig;
  onChange(patch: Partial<WelcomeCardConfig>): void;
}) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
      return toast.error(t('Bitte ein PNG-, JPEG- oder WebP-Bild wählen.'));
    if (file.size > MAX_UPLOAD) return toast.error(t('Das Bild ist größer als 8 MB.'));
    setUploading(true);
    try {
      const res = await api.upload<{ name: string }>(`/guilds/${enc(guildId)}/uploads/background`, file);
      onChange({ background: 'image', backgroundImage: res.name });
      toast.success(t('Bild hochgeladen. Vergiss nicht zu speichern.'));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="stack">
      <Field label={t('Hintergrund')}>
        <Tabs
          value={value.background}
          onChange={(background) => onChange({ background })}
          tabs={[
            { value: 'gradient', label: t('Verlauf') },
            { value: 'color', label: t('Farbe') },
            { value: 'image', label: t('Eigenes Bild') },
          ]}
        />
      </Field>

      {value.background === 'image' ? (
        <div className="upload-row">
          {value.backgroundImage ? (
            <img src={`/api/uploads/${value.backgroundImage}`} alt={t('Aktueller Hintergrund')} className="upload-thumb" />
          ) : (
            <div className="upload-thumb empty">{t('Kein Bild')}</div>
          )}
          <div className="stack">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => upload(e.target.files?.[0])}
            />
            <Button variant="secondary" small loading={uploading} onClick={() => fileRef.current?.click()}>
              <ImageUp size={16} /> {value.backgroundImage ? t('Anderes Bild') : t('Bild hochladen')}
            </Button>
            {value.backgroundImage && (
              <Button variant="ghost" small onClick={() => onChange({ backgroundImage: null, background: 'gradient' })}>
                <Trash2 size={16} /> {t('Entfernen')}
              </Button>
            )}
            <span className="field-hint">{t('PNG, JPEG oder WebP bis 8 MB. Wird auf 1100 × 500 zugeschnitten.')}</span>
          </div>
        </div>
      ) : (
        <Grid>
          <Field label={value.background === 'gradient' ? t('Farbe oben links') : t('Hintergrundfarbe')}>
            <ColorPicker value={value.backgroundColor} onChange={(backgroundColor) => onChange({ backgroundColor })} />
          </Field>
          {value.background === 'gradient' && (
            <Field label={t('Farbe unten rechts')}>
              <ColorPicker value={value.gradientTo} onChange={(gradientTo) => onChange({ gradientTo })} />
            </Field>
          )}
        </Grid>
      )}

      <Field label={t('Abdunkeln: {n} %', { n: value.overlayOpacity })} hint={t('Macht den Text auf hellen Bildern besser lesbar.')}>
        <input
          type="range"
          className="range"
          min={0}
          max={90}
          step={5}
          value={value.overlayOpacity}
          onChange={(e) => onChange({ overlayOpacity: Number(e.target.value) })}
        />
      </Field>

      <Grid>
        <Field label={t('Titel')} hint={t('{user.name}, {server}, {memberCount} …')}>
          <TextInput value={value.title} onChange={(title) => onChange({ title })} maxLength={120} />
        </Field>
        <Field label={t('Untertitel')}>
          <TextInput value={value.subtitle} onChange={(subtitle) => onChange({ subtitle })} maxLength={120} />
        </Field>
        <Field label={t('Rahmen um das Profilbild')}>
          <ColorPicker value={value.accentColor} onChange={(accentColor) => onChange({ accentColor })} />
        </Field>
        <Field label={t('Textfarbe')}>
          <ColorPicker value={value.textColor} onChange={(textColor) => onChange({ textColor })} />
        </Field>
      </Grid>
    </div>
  );
}

// Live-Vorschau der Karte (vom Server gerendert, kurz verzögert, damit nicht jeder Tastendruck rendert).
export function WelcomeCardPreview({ guildId, value }: { guildId: string; value: WelcomeCardConfig }) {
  const [url, setUrl] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(value);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .postForBlob(`/guilds/${enc(guildId)}/welcome/card-preview`, JSON.parse(key) as WelcomeCardConfig)
        .then((blob) => {
          if (cancelled) return;
          if (urlRef.current) URL.revokeObjectURL(urlRef.current);
          urlRef.current = URL.createObjectURL(blob);
          setUrl(urlRef.current);
          setError(null);
        })
        .catch((e: Error) => !cancelled && setError(e.message))
        .finally(() => !cancelled && setLoading(false));
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [guildId, key]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  return (
    <div className={`card-preview ${loading ? 'loading' : ''}`}>
      {url ? (
        <img src={url} alt={t('Vorschau der Willkommenskarte (mit dem Bot als Beispiel)')} />
      ) : (
        <div className="card-preview-empty">{error ?? t('Vorschau wird erstellt …')}</div>
      )}
      {loading && url && (
        <span className="card-preview-spinner" aria-hidden="true">
          <RefreshCw size={14} />
        </span>
      )}
      {error && url && <div className="alert alert-error small">{error}</div>}
    </div>
  );
}
