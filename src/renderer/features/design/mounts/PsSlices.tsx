import { ArrowDownToLine, Copy, ImageOff, LocateFixed } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { type PsOriginal, readPsAsset } from '../host/ps-original';
import { translate, useTranslation } from '../host/translation';
import { type MaterialFile, saveMaterialsAs } from '../vetta/src/materials/export-materials';
import { dataUrlToBytes } from '../vetta/src/mockup/binary';
import { getPluginCtx, notify } from '../vetta/src/plugin-context';
import { assetFileName, type PsLayer, type pageAssets } from './ps-inspect';

type Groups = ReturnType<typeof pageAssets>;
type Slice = Groups[number][number];

function fileName(layer: Slice, url: string) {
  return assetFileName(layer.node.name, layer.node.assetId, url.slice(5, url.indexOf(';')));
}

function saved(path: string | null) {
  if (path) notify({ message: translate('psView.saved'), variant: 'success' });
}

export function SlicePreview({ original, layer }: { original: PsOriginal; layer: Slice }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>();
  const [saving, setSaving] = useState(false);
  const { assetId } = layer.node;
  const meta = original.assets.find((a) => a.id === assetId);
  const title = t('psView.save');
  useEffect(() => {
    let live = true;
    setUrl(undefined);
    void readPsAsset(original, assetId).then(
      (data) => {
        if (live) setUrl(data);
      },
      () => {
        if (live) setUrl(null);
      }
    );
    return () => {
      live = false;
    };
  }, [original, assetId]);

  const save = async () => {
    if (!url || saving) return;
    setSaving(true);
    try {
      const name = fileName(layer, url);
      const ext = name.slice(name.lastIndexOf('.') + 1);
      saved(
        await getPluginCtx().fs.saveAs(name, url.slice(url.indexOf(',') + 1), 'base64', {
          title,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        })
      );
    } catch (error) {
      notify({ message: t('psView.saveFailed'), error });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex items-center gap-2.5">
      <div className="vetd-checkerboard grid size-[48px] shrink-0 place-items-center overflow-hidden rounded-[6px] border border-line bg-background p-1">
        {url ? (
          <img
            src={url}
            alt={layer.node.name}
            draggable={false}
            className="max-h-[38px] max-w-[38px] object-contain"
            onError={() => setUrl(null)}
          />
        ) : url === null ? (
          <ImageOff className="size-4 text-muted-foreground" />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium" title={layer.node.name}>
          {layer.node.name}
        </div>
        <div className="mt-1 text-muted-foreground">
          {url === null ? t('psView.unavailable') : `${meta?.width} × ${meta?.height} px`}
        </div>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        title={t('psView.copySlice')}
        aria-label={t('psView.copySlice')}
        disabled={!url}
        onClick={() => {
          if (url)
            void getPluginCtx()
              .ui.copyImage(url)
              .then(
                () => notify({ message: t('psView.copiedSlice'), variant: 'success' }),
                (error) => notify({ message: t('psView.copyFailed'), error })
              );
        }}
      >
        <Copy />
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        disabled={!url || saving}
        title={title}
        aria-label={title}
        onClick={() => void save()}
      >
        <ArrowDownToLine />
      </Button>
    </div>
  );
}

export function PsSlices({
  original,
  groups,
  boardId,
  onSelect,
}: {
  original: PsOriginal;
  groups: Groups;
  boardId: string;
  onSelect: (layer: PsLayer) => void;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [offset, setOffset] = useState(0);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const limit = 12;
  const title = t('psView.downloadAll');
  async function saveAll() {
    if (saving) return;
    setSaving(true);
    const files: MaterialFile[] = [];
    let total = 0;
    try {
      // Bound peak memory and use one native dialog. Do not export a partial selection on error.
      for (const [layer] of groups) {
        const url = await readPsAsset(original, layer.node.assetId);
        if (!live.current) return;
        const bytes = dataUrlToBytes(url);
        // Different (label, ID) pairs can produce the same filename, even before case folding.
        const name = `${String(files.length + 1).padStart(2, '0')}-${fileName(layer, url)}`;
        total += bytes.byteLength + 76 + 2 * new TextEncoder().encode(name).length;
        if (total + 22 > 32 * 1024 * 1024) {
          notify({
            message: t('psView.tooLarge'),
          });
          return;
        }
        files.push({ frameId: layer.node.assetId, fileName: name, bytes });
      }
      saved(
        await saveMaterialsAs(
          { kind: 'images', files },
          boardId,
          (name, content, options) => getPluginCtx().fs.saveAs(name, content, 'base64', options),
          title
        )
      );
    } catch (error) {
      if (live.current)
        notify({
          message: t('psView.downloadFailed'),
          error,
        });
    } finally {
      if (live.current) setSaving(false);
    }
  }
  if (!groups.length) return <p className="p-4 text-muted-foreground">{t('psView.noSlices')}</p>;
  return (
    <div className="px-4 pb-3">
      <div className="flex items-center justify-between gap-1 pt-3 pb-1">
        <span className="text-muted-foreground">
          {t('psView.assetCount', { count: groups.length })}
        </span>
        {groups.length > 1 && (
          <Button variant="outline" size="sm" disabled={saving} onClick={() => void saveAll()}>
            <ArrowDownToLine />
            {saving ? t('psView.packing') : title}
          </Button>
        )}
      </div>
      {groups.slice(offset, offset + limit).map((group) => (
        <div key={group[0].node.assetId} className="border-line border-b py-3">
          <SlicePreview original={original} layer={group[0]} />
          <div className="mt-1.5 flex max-h-20 flex-wrap items-center gap-1 overflow-auto">
            {group.map((layer, i) => (
              <Button
                key={layer.key}
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                onClick={() => onSelect(layer)}
              >
                <LocateFixed />
                {t('psView.locate')}
                {group.length > 1 ? ` ${i + 1}` : ''}
              </Button>
            ))}
          </div>
        </div>
      ))}
      {groups.length > limit && (
        <div className="mt-3 flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={!offset}
            onClick={() => setOffset(offset - limit)}
          >
            {t('psView.previous')}
          </Button>
          <span>
            {offset / limit + 1} / {Math.ceil(groups.length / limit)}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={offset + limit >= groups.length}
            onClick={() => setOffset(offset + limit)}
          >
            {t('psView.next')}
          </Button>
        </div>
      )}
    </div>
  );
}
