import { useTranslation } from '@vetta-org/plugin-sdk';
import { Copy, Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { copyImageToClipboard } from '@/components/chat/imageClipboard';
import { addToast } from '@/components/ui/toast';
import { materialFileName } from '../vetta/src/materials/export-materials';
import { bytesToBase64, dataUrlToBytes } from '../vetta/src/mockup/binary';
import { loadImage } from '../vetta/src/mockup/load-image';
import { buildImagePdf } from '../vetta/src/mockup/pdf';
import { getPluginCtx } from '../vetta/src/plugin-context';
import type { DesignSession } from '../vetta/src/vetd/design-session';
import type { VetdFrameEntry } from '../vetta/src/vetd/manifest-types';
import { StudioSelect } from './controls';
import { cropRegion, type SelectionBox } from './document-tools';
import { StudioButton } from './StudioShell';
import { useStudioStrings } from './useStudioStrings';

interface ExportProps {
  frame: VetdFrameEntry;
  session: DesignSession;
  box?: SelectionBox;
  capture: (id: string, ratio: number, signal?: AbortSignal) => Promise<string>;
}

export async function renderSelection(
  image: HTMLImageElement,
  frame: { width: number; height: number },
  box: SelectionBox | undefined,
  ratio: number,
  format: string
) {
  const area = cropRegion(
    frame,
    { width: image.naturalWidth, height: image.naturalHeight },
    box,
    ratio
  );
  if (!area) throw new Error('Selection is outside the artboard or too large');
  const { sx, sy, sw, sh, width, height } = area;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas');
    const jpeg = format === 'pdf' || format === 'jpg';
    if (jpeg) {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
    const mime = jpeg ? 'image/jpeg' : `image/${format}`;
    const url = canvas.toDataURL(mime, 0.95);
    if (!url.startsWith(`data:${mime};base64,`)) throw new Error('Image encoder unavailable');
    return format === 'pdf'
      ? `data:application/pdf;base64,${bytesToBase64(buildImagePdf([{ jpeg: dataUrlToBytes(url), width, height }], width / ratio))}`
      : url;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function QuickExportSection({ session, frame, box, capture }: ExportProps) {
  const { t } = useStudioStrings();
  const { t: vt } = useTranslation();
  const [ratio, setRatio] = useState(2);
  const [preferred, setFormat] = useState('png');
  const format = box && preferred === 'pdf' ? 'png' : preferred;
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  // Retries replace the last result instead of stacking sticky errors over the copy button.
  const report = (type: 'success' | 'error', description: string) =>
    addToast({ id: 'studio-quick-export', title: vt('tab.label'), type, description });
  // biome-ignore lint/correctness/useExhaustiveDependencies: an in-flight image belongs to this exact document, artboard and crop.
  useEffect(
    () => () => task.current?.abort(),
    [session, frame.id, frame.width, frame.height, box?.x, box?.y, box?.width, box?.height]
  );
  const run = async (copy: boolean) => {
    if (task.current) return;
    const failed = t('Export failed. Check the selection and try again.');
    if (!cropRegion(frame, frame, box, ratio)) {
      report('error', failed);
      return;
    }
    const ctrl = new AbortController();
    task.current = ctrl;
    setBusy(true);
    const render = async () => {
      await session.waitForEdits();
      ctrl.signal.throwIfAborted();
      const shot = await capture(frame.id, ratio, ctrl.signal);
      ctrl.signal.throwIfAborted();
      const image = await loadImage(shot);
      ctrl.signal.throwIfAborted();
      const url = await renderSelection(image, frame, box, ratio, copy ? 'png' : format);
      ctrl.signal.throwIfAborted();
      return url;
    };
    try {
      if (copy) {
        await copyImageToClipboard(render());
        if (!ctrl.signal.aborted) report('success', vt('canvas.frame.copyImage.done'));
      } else {
        const url = await render();
        const title = `${frame.title || frame.id}${box ? '-selection' : ''}@${ratio}x`;
        const file = materialFileName(0, { title, id: frame.id }, format).slice(3);
        await getPluginCtx().fs.saveAs(file, url.slice(url.indexOf(',') + 1), 'base64', {
          title: t('Quick export'),
          filters: [{ name: format.toUpperCase(), extensions: [format] }],
        });
      }
    } catch (error) {
      if (!ctrl.signal.aborted) {
        ctrl.abort();
        console.warn('[design]', error);
        report('error', copy ? vt('canvas.frame.copyImage.failed') : failed);
      }
    } finally {
      task.current = null;
      setBusy(false);
    }
  };
  return (
    <div
      data-quick-export=""
      className="flex shrink-0 items-center gap-1.5 border-t border-border p-2.5"
    >
      <StudioSelect
        label={t('Export scale')}
        value={String(ratio)}
        disabled={busy}
        onChange={(value) => setRatio(Number(value))}
        className="w-[48px] gap-0.5 px-1.5"
        options={[1, 2, 3].map((n) => ({ label: `${n}×`, value: String(n) }))}
      />
      <StudioSelect
        label={t('Export format')}
        value={format}
        disabled={busy}
        onChange={setFormat}
        className="w-[66px] gap-0.5 px-1.5"
        options={(box ? ['png', 'jpg', 'webp'] : ['png', 'jpg', 'webp', 'pdf']).map((value) => ({
          label: value.toUpperCase(),
          value,
        }))}
      />
      <button
        type="button"
        title={t('Quick export')}
        disabled={busy}
        onClick={() => void run(false)}
        className="flex h-[28px] min-w-0 flex-1 items-center justify-center gap-1 rounded-[6px] bg-brand px-1 font-medium text-brand-foreground hover:brightness-95 disabled:opacity-50"
      >
        <Download size={14} />
        <span className="truncate">{busy ? '…' : t('Export')}</span>
      </button>
      <StudioButton title={t('Copy image')} disabled={busy} onClick={() => void run(true)}>
        <Copy size={14} />
      </StudioButton>
    </div>
  );
}
