import { Dialog, DialogHeader, DialogDescription, DialogFooter, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DesignRoot } from "../../../mounts/DesignRoot";

interface ConfirmDialogProps {
	title: string;
	description: string;
	confirmLabel: string;
	cancelLabel: string;
	/** 危险动作用红色确认按钮（删除）。 */
	danger?: boolean;
	/**
	 * 压在全屏模态上时传 `PLUGIN_LAYERS.nestedContent`：宿主 Dialog 的内容层默认
	 * 拿宿主令牌（51），会被插件自己的宫格（1000）盖住。见 canvas/layers.ts。
	 */
	zIndexLevel?: number;
	onConfirm(): void;
	onCancel(): void;
}

/**
 * 画布与画廊的二次确认框；宿主负责模态层级、焦点与 Escape。
 */
export function ConfirmDialog({
	title,
	description,
	confirmLabel,
	cancelLabel,
	danger,
	zIndexLevel,
	onConfirm,
	onCancel,
}: ConfirmDialogProps) {
	return (
		<Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
			<DialogPopup className="max-w-sm" bottomStickOnMobile={false} zIndexLevel={zIndexLevel}>
				<DesignRoot>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						<DialogDescription>{description}</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" size="sm" onClick={onCancel}>{cancelLabel}</Button>
						<Button variant={danger ? "destructive" : "default"} size="sm" onClick={onConfirm}>{confirmLabel}</Button>
					</DialogFooter>
				</DesignRoot>
			</DialogPopup>
		</Dialog>
	);
}
