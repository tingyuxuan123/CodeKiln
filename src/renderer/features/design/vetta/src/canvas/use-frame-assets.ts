import { useTranslation } from "@vetta-org/plugin-sdk";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { writeOwnedDesignAsset } from "../../../host/owned-context";
import { useActivityTab } from "../../sdk/activity-tab";
import { buildFrameAssetPrompt, type FrameAssetTarget, importFrameAsset } from "../assets/frame-assets";
import { getPluginCtx, notify } from "../plugin-context";
import type { DesignSession } from "../vetd/design-session";
import { getCanvasController } from "./design-runtime";

/** Only an explicit canvas action requests a fill or imports a selected file. */
export function useFrameAssets(session: DesignSession, cwd: string | null, enabled: boolean) {
	const { t } = useTranslation();
	const { sessionId } = useActivityTab();
	const owner = useMemo(() => ({ session, sessionId, cwd, enabled }), [session, sessionId, cwd, enabled]);
	const active = useRef<typeof owner | null>(null);
	useLayoutEffect(() => {
		active.current = owner;
		return () => { active.current = null; };
	}, [owner]);

	type Request = { owner: typeof owner; target: FrameAssetTarget; sessionId: string; cwd: string };
	const fileInput = useRef<HTMLInputElement>(null);
	const picking = useRef<Request | null>(null);
	const running = useRef(false);
	const [busy, setBusy] = useState(false);

	const isCurrent = (request: Request): boolean => {
		const { frame } = request.target;
		return active.current === request.owner &&
			getCanvasController(request.cwd)?.session === request.owner.session &&
			request.owner.session.manifest.frames.some((entry) => entry.id === frame.id && entry.file === frame.file);
	};

	const requestFor = (frameId: string): Request | null => {
		if (!enabled || !sessionId || !cwd || running.current) return null;
		const prefix = `${cwd.replace(/\/+$/, "")}/`;
		if (!session.dirPath.startsWith(prefix)) return null;
		const frame = session.manifest.frames.find((entry) => entry.id === frameId);
		if (!frame) return null;
		const request = { owner, target: { dir: session.dirPath.slice(prefix.length), frame }, sessionId, cwd };
		return isCurrent(request) ? request : null;
	};

	const upload = (request: Request, file: File, valid: () => boolean = () => true) => {
		const canWrite = () => isCurrent(request) && valid();
		const target = { sessionId: request.sessionId, cwd: request.cwd, designDir: request.target.dir };
		return importFrameAsset(file, canWrite, (relative, base64) => writeOwnedDesignAsset(target, relative, base64, canWrite));
	};
	const run = async (request: Request, file?: File): Promise<void> => {
		if (!isCurrent(request) || running.current) return;
		running.current = true;
		setBusy(true);
		let asset: string | null = null;
		try {
			const ctx = getPluginCtx();
			if (file) {
				asset = await upload(request, file);
				if (!asset || !isCurrent(request)) return;
			}
			const delivery = await ctx.conversation.sendPrompt(
				buildFrameAssetPrompt(request.target, ctx.i18n.locale, asset ?? undefined),
				{ sessionId: request.sessionId, cwd: request.cwd, skipIfStreaming: true },
			);
			if (delivery.status !== "sent") throw new Error(delivery.error?.message ?? "Design request was not sent");
			notify({ variant: "success", message: t(file ? "canvas.assets.uploadSent" : "canvas.assets.fillSent") });
		} catch (error) {
			notify({ message: asset
				? t("canvas.assets.importedNotSent", { file: asset })
				: t(file ? "canvas.assets.uploadFailed" : "canvas.assets.fillFailed"), error });
		} finally {
			running.current = false;
			if (active.current) setBusy(false);
		}
	};

	return {
		disabled: !enabled || !sessionId || !cwd || busy,
		// A layer is placed directly by the user. Never dispatch a conversation for this import.
		async importLayerImage(frameId: string, file: File, valid: () => boolean) {
			const request = requestFor(frameId);
			return request ? upload(request, file, valid) : null;
		},
		fileInput,
		fill(frameId: string) {
			const request = requestFor(frameId);
			if (request) void run(request);
		},
		pickFile(frameId: string) {
			const request = requestFor(frameId);
			const input = fileInput.current;
			if (!request || !input) return;
			picking.current = request;
			input.value = "";
			input.click();
		},
		useFile(file: File | undefined) {
			const request = picking.current;
			picking.current = null;
			if (request && file) void run(request, file);
		},
	};
}
