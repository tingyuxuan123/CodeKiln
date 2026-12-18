import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { addToast } from '@/components/ui/toast';
import { useNativeCaptionScrim } from '@/hooks/useNativeCaptionScrim';
import { useOverlayGuard } from '@/hooks/useOverlayGuard';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { Z_INDEX } from '@/lib/z-index';
import { copyImageToClipboard } from './imageClipboard';

/** 与遮罩的 `bg-black/75` 一致：Windows 原生按钮区按同一层压暗，不留亮底。 */
const LIGHTBOX_SCRIM = 'rgba(0, 0, 0, 0.75)';

interface ZoomableImageProps {
  src: string;
  alt?: string;
  onZoom?: () => void;
  className?: string;
  /** 点击区域；需要把图片限制在父级宽度内时传 `block w-full` */
  frameClassName?: string;
  /** 解码失败：需要判断「解不出像素」时读 event.currentTarget.naturalWidth */
  onError?: (event: { currentTarget: HTMLImageElement }) => void;
  onLoad?: (event: { currentTarget: HTMLImageElement }) => void;
}

/** 消息里的图片：点击全屏预览，点遮罩或 Esc 关闭 */
export function ZoomableImage({
  src,
  alt = '',
  onZoom,
  className,
  frameClassName,
  onError,
  onLoad,
}: ZoomableImageProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const copy = async () => {
    try {
      await copyImageToClipboard(src);
      addToast({ type: 'success', title: t('Image copied') });
    } catch (error: unknown) {
      addToast({
        type: 'error',
        title: t('Could not copy image'),
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <button
              type="button"
              title={alt || undefined}
              onClick={onZoom ?? (() => setOpen(true))}
              className={cn('cursor-zoom-in', frameClassName)}
            >
              <img src={src} alt={alt} className={className} onError={onError} onLoad={onLoad} />
            </button>
          }
          onContextMenu={(event) => event.stopPropagation()}
        />
        <ContextMenuPopup className="min-w-36">
          <ContextMenuItem closeOnClick onClick={() => void copy()}>
            {t('Copy image')}
          </ContextMenuItem>
        </ContextMenuPopup>
      </ContextMenu>
      {open && <ImageLightbox src={src} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

/** 工具卡片的动画会建立 fixed 包含块；顶层 Portal 避免预览被卡片裁剪。 */
export function ImageLightbox({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  useOverlayGuard();
  useNativeCaptionScrim(true, LIGHTBOX_SCRIM);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  return createPortal(
    <button
      type="button"
      onClick={onClose}
      className="fixed inset-0 flex cursor-zoom-out items-center justify-center bg-black/75"
      style={{ zIndex: Z_INDEX.NESTED_MODAL_BACKDROP }}
      data-enso-float=""
    >
      <img src={src} alt={alt} className="max-h-[92vh] max-w-[92vw] rounded-lg object-contain" />
    </button>,
    document.body
  );
}
