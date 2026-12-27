import { useEffect, useState } from 'react';
import { ImageLightbox } from '@/components/chat/ZoomableImage';
import { useI18n } from '@/i18n';

export interface ImageDimensions {
  width: number;
  height: number;
}

/**
 * Files 面板内置图片预览：只通过 img 展示经 workspaceFiles.readImage 授权读取的图片（含 SVG），
 * 不内联 SVG，也不接收磁盘或远程 URL。
 */
export function FileImagePreview({
  src,
  alt,
  onDimensions,
}: {
  src: string;
  alt: string;
  onDimensions?: (dimensions: ImageDimensions | null) => void;
}) {
  const { t } = useI18n();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const failed = failedSrc === src;

  useEffect(() => {
    void src;
    setZoomOpen(false);
    onDimensions?.(null);
  }, [src, onDimensions]);

  if (failed) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
        {t('Could not preview this image.')}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full p-4">
      <button
        type="button"
        onClick={() => setZoomOpen(true)}
        aria-label={t('Image preview')}
        className="flex h-full w-full min-h-0 min-w-0 cursor-zoom-in items-center justify-center rounded-md bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <img
          data-viewer="image"
          src={src}
          alt={alt}
          draggable={false}
          className="file-image-checker block max-h-full max-w-full rounded-md border border-line/70 object-contain"
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            onDimensions?.(
              naturalWidth > 0 && naturalHeight > 0
                ? { width: naturalWidth, height: naturalHeight }
                : null
            );
          }}
          onError={() => {
            setFailedSrc(src);
            onDimensions?.(null);
          }}
        />
      </button>
      {zoomOpen && <ImageLightbox src={src} alt={alt} onClose={() => setZoomOpen(false)} />}
    </div>
  );
}
