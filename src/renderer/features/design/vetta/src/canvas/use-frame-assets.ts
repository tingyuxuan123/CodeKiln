import { useTranslation } from "@vetta-org/plugin-sdk";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DesignProjectOwner, writeOwnedDesignAsset } from "../../../host/owned-context";
import { useActivityTab } from "../../sdk/activity-tab";
import { buildFrameAssetPrompt, type FrameAssetTarget, importFrameAsset } from "../assets/frame-assets";
import { getPluginCtx, notify } from "../plugin-context";
import type { DesignSession } from "../vetd/design-session";
import { getCanvasController } from "./design-runtime";

/** Only an explicit canvas action requests a fill or imports a selected file. */
export function useFrameAssets(
	session: DesignSession,
	cwd: string | null,
	{ canSendPrompt, canImportAsset }: { canSendPrompt: boolean; canImportAsset: boolean },
) {
	const { t } = useTranslation();
	const { sessionId } = useActivityTab();
	const projectId = useContext(DesignProjectOwner);
	// A chat state change invalidates a pending prompt picker, not a local layer import.
	const owner = useMemo(() => {
		const ref = sessionId ? { sessionId } : projectId ? { projectId } : null;
		return ref && cwd ? { session, ref, cwd } : null;
	}, [session, sessionId, projectId, cwd]);
	const prompt = useMemo(() => canSendPrompt && owner ? { ...owner } : null, [owner, canSendPrompt]);
	const layer = useMemo(() => canImportAsset && owner ? { ...owner } : null, [owner, canImportAsset]);
	const active = useRef<{ prompt: typeof prompt; layer: typeof layer } | null>(null);
	useLayoutEffect(() => {
		active.current = { prompt, layer };
		return () => { active.current = null; };
	}, [prompt, layer]);

	type Request = { kind: "prompt" | "layer"; owner: NonNullable<typeof owner>; target: FrameAssetTarget };
	const fileInput = useRef<HTMLInputElement>(null);
	const picking = useRef<Request | null>(null);
	const running = useRef(false);
	const [busy, setBusy] = useState(false);

	const isCurrent = (request: Request): boolean => {
		const { frame } = request.target;
		const { session, cwd } = request.owner;
		return active.current?.[request.kind] === request.owner &&
			getCanvasController(cwd)?.session === session &&
			session.manifest.frames.some((entry) => entry.id === frame.id && entry.file === frame.file);
	};

	const requestFor = (frameId: string, kind: Request["kind"]): Request | null => {
		const owner = kind === "prompt" ? prompt : layer;
		if (!owner || running.current) return null;
		const { session, cwd } = owner;
		const prefix = `${cwd.replace(/\/+$/, "")}/`;
		if (!session.dirPath.startsWith(prefix)) return null;
		const frame = session.manifest.frames.find((entry) => entry.id === frameId);
		if (!frame) return null;
		const request = { kind, owner, target: { dir: session.dirPath.slice(prefix.length), frame } };
		return isCurrent(request) ? request : null;
	};

	const upload = (request: Request, file: File, valid: () => boolean = () => true) => {
		const canWrite = () => isCurrent(request) && valid();
		const { ref, cwd } = request.owner;
		const target = { ...ref, cwd, designDir: request.target.dir };
		return importFrameAsset(file, canWrite, (relative, base64) => writeOwnedDesignAsset(target, relative, base64, canWrite));
	};
	const run = async <T>(request: Request, action: () => Promise<T>): Promise<T | null> => {
		if (!isCurrent(request) || running.current) return null;
		running.current = true;
		setBusy(true);
		try {
			return await action();
		} finally {
			running.current = false;
			if (active.current) setBusy(false);
		}
	};
	const send = (request: Request, file?: File) => run(request, async () => {
		let asset: string | null = null;
		try {
			const ctx = getPluginCtx();
			if (file) {
				asset = await upload(request, file);
				if (!asset || !isCurrent(request)) return;
			}
			const delivery = await ctx.conversation.sendPrompt(
				buildFrameAssetPrompt(request.target, ctx.i18n.locale, asset ?? undefined),
				{ ...request.owner.ref, cwd: request.owner.cwd, skipIfStreaming: true },
			);
			if (delivery.status !== "sent") throw new Error(delivery.error?.message ?? "Design request was not sent");
			notify({ variant: "success", message: t(file ? "canvas.assets.uploadSent" : "canvas.assets.fillSent") });
		} catch (error) {
			notify({ message: asset
				? t("canvas.assets.importedNotSent", { file: asset })
				: t(file ? "canvas.assets.uploadFailed" : "canvas.assets.fillFailed"), error });
		}
	});

	return {
		disabled: !prompt || busy,
		canImportAsset: !!layer && !busy,
		// A layer is placed directly by the user. Never dispatch a conversation for this import.
		async importLayerImage(frameId: string, file: File, valid: () => boolean) {
			const request = requestFor(frameId, "layer");
			return request ? run(request, () => upload(request, file, valid)) : null;
		},
		fileInput,
		fill(frameId: string) {
			const request = requestFor(frameId, "prompt");
			if (request) void send(request);
		},
		pickFile(frameId: string) {
			const request = requestFor(frameId, "prompt");
			const input = fileInput.current;
			if (!request || !input) return;
			picking.current = request;
			input.value = "";
			input.click();
		},
		useFile(file: File | undefined) {
			const request = picking.current;
			picking.current = null;
			if (request && file) void send(request, file);
		},
	};
}
