import { useDraggable } from '@dnd-kit/core';
import { Editor, type EditorOptions } from '@pierre/diffs/edit';
import { EditProvider, File, useWorkerPool, Virtualizer } from '@pierre/diffs/react';
import { previewImageMime } from '@shared/markdownPreviewImage';
import { projectDisplayName } from '@shared/projectName';
import type { FilesDirEntry } from '@shared/types';
import type { ProjectedMessage } from '@shared/types/agent';
import {
  Check,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  FolderOpen,
  RefreshCw,
  Search,
  WrapText,
} from 'lucide-react';
import {
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ConfirmDialog } from '@/components/chat/ConfirmDialog';
import { CODE_THEME, ensureHighlighter } from '@/components/chat/codeHighlighter';
import {
  insertComposerMention,
  requestFocusComposer,
} from '@/components/chat/composerMentionBridge';
import type { DragPayload } from '@/components/chat/dragDrop';
import { copyImageToClipboard } from '@/components/chat/imageClipboard';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { addToast } from '@/components/ui/toast';
import { isDesignPreviewRel, openDesignDirectory } from '@/features/design/host/preview-files';
import { DesignFilePreview } from '@/features/design/mounts/DesignFilePreview';
import { useCodeHighlightOptions } from '@/hooks/useColorScheme';
import { useI18n } from '@/i18n';
import { fileLanguage } from '@/lib/fileLanguage';
import {
  addSidePanelBrowser,
  pinSidePanelDock,
  registerFilesOpener,
  registerFilesTabCloser,
} from '@/lib/sidePanelDock';
import { cn } from '@/lib/utils';
import { fileViewerKey, pluginFileViewersFor, usePluginFileViewers } from '@/plugins/fileViewers';
import { PluginFrame } from '@/plugins/PluginView';
import { useSessionsStore } from '@/stores/sessions';
import { hasAuthoritativeMessages } from '@/stores/sessions/messageCache';
import { buildTimeline } from '@/stores/sessions/timeline';
import { sessionWorkspaceCwd } from '@/stores/sessions/workspaceCwd';
import { useSettingsStore } from '@/stores/settings';
import { FileExternalOpenButton } from './FileExternalOpenButton';
import { FileImagePreview, type ImageDimensions } from './FileImagePreview';
import { FilesSearchPane } from './FilesSearchPane';
import { FileTypeIcon } from './fileIcons';
import { FileMarkdownPreview } from './filePreviewMarkdown';
import { ancestorDirs, applyCompletedWrites } from './filesTreeRefresh';
import {
  fileHighlightCacheKey,
  fromPreviewKey,
  isRasterImageRel,
  isSvgRel,
  isValidImageDataUrl,
  type RelMutation,
  remapRelForRename,
  renameDraftDecision,
  shouldCloseForDelete,
  toggleViewMode,
  toPreviewKey,
  wasPathInvalidated,
} from './filesViewRel';
import { readWorkspaceDocument, refreshWorkspaceDocument } from './filesWorkspaceRefresh';
import { FileTreeMenu, isMarkdownRel, revealLabel } from './fileTreeMenu';
import {
  extractHtmlTitle,
  fileBreadcrumbs,
  isHtmlRel,
  workspaceBrowserTabId,
} from './htmlFileMeta';
import { idsToClose } from './tabCloseActions';

const FILE_OPTIONS_SCROLL = {
  theme: CODE_THEME,
  disableFileHeader: true,
  overflow: 'scroll',
  preferredHighlighter: 'shiki-js',
  useTokenTransformer: true,
} as const;

const FILE_OPTIONS_WRAP = {
  theme: CODE_THEME,
  disableFileHeader: true,
  overflow: 'wrap',
  preferredHighlighter: 'shiki-js',
  useTokenTransformer: true,
} as const;

const VIRTUALIZER_STYLE = { height: '100%', overflow: 'auto' } as const;

const WORD_WRAP_KEY = 'enso:files:word-wrap';

function readWordWrapPreference(): boolean {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(WORD_WRAP_KEY) !== '0' : true;
  } catch {
    return true;
  }
}

function writeWordWrapPreference(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WORD_WRAP_KEY, enabled ? '1' : '0');
    }
  } catch {
    // ignore storage failures in restricted environments
  }
}

function createEditor<A>(options: EditorOptions<A>) {
  return new Editor(options);
}

function joinRel(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

function fileName(rel: string): string {
  return rel.split('/').pop() || rel;
}

function dirOf(rel: string): string {
  const idx = rel.lastIndexOf('/');
  return idx < 0 ? '' : rel.slice(0, idx);
}

interface OpenDoc {
  rel: string;
  contents: string;
  draft: string;
  version: number;
  dirty: boolean;
  conflict: boolean;
  tooLarge?: boolean;
  preview?: boolean;
  designPreview?: boolean;
  /** 纯位图图片文件（仅支持图片预览，不可切源码或文本写盘） */
  imageOnly?: boolean;
  /** 经 workspaceFiles.readImage 校验读取的图片 data URL */
  imageDataUrl?: string;
  /** 文本正文是否已加载（SVG 初始仅预览时为 false，避免误把空草稿写盘） */
  textLoaded?: boolean;
  /** 同 tab 内的 source/preview 切换（Markdown / SVG）；undefined 视为 source */
  viewMode?: 'source' | 'preview';
  pluginViewer?: string;
}

const EMPTY_MESSAGES: ProjectedMessage[] = [];

interface FilesViewProps {
  conversationId: string;
  projectId: string;
  visible?: boolean;
}

export function FilesView({ conversationId, projectId, visible = true }: FilesViewProps) {
  const { t } = useI18n();
  const pluginViewers = usePluginFileViewers();
  const [wordWrap, setWordWrap] = useState<boolean>(() => readWordWrapPreference());
  const fileOptions = useCodeHighlightOptions(wordWrap ? FILE_OPTIONS_WRAP : FILE_OPTIONS_SCROLL);
  const req = useMemo(() => ({ conversationId, projectId }), [conversationId, projectId]);
  const workspaceRevision = useSessionsStore(
    (s) => s.workspaceRevisionByConversation[conversationId] ?? 0
  );
  const workspaceMigrating = useSessionsStore((s) =>
    Boolean(s.conversations[conversationId]?.workspaceMigrating)
  );
  const readFile = useCallback(
    (rel: string) =>
      readWorkspaceDocument(
        () => window.electronAPI.workspaceFiles.read({ ...req, rel }),
        () => {
          const state = useSessionsStore.getState();
          return {
            revision: state.workspaceRevisionByConversation[conversationId] ?? 0,
            migrating: Boolean(state.conversations[conversationId]?.workspaceMigrating),
          };
        }
      ),
    [conversationId, req]
  );
  const readImageFile = useCallback(
    async (rel: string) => {
      const mime = previewImageMime(rel);
      if (!mime) return { ok: false as const, error: 'unsupported' };
      const result = await readWorkspaceDocument(
        () => window.electronAPI.workspaceFiles.readImage({ ...req, rel }),
        () => {
          const state = useSessionsStore.getState();
          return {
            revision: state.workspaceRevisionByConversation[conversationId] ?? 0,
            migrating: Boolean(state.conversations[conversationId]?.workspaceMigrating),
          };
        }
      );
      if (!result) return null;
      if (!result.ok) return result;
      if (!isValidImageDataUrl(result.dataUrl, mime)) {
        return { ok: false as const, error: 'unsupported' };
      }
      return result;
    },
    [conversationId, req]
  );
  const workerPool = useWorkerPool();
  const workerWorking = Boolean(workerPool?.isWorkingPool());
  const [highlighterReady, setHighlighterReady] = useState(false);
  const ready = workerWorking || highlighterReady;
  const [openDocs, setOpenDocs] = useState<OpenDoc[]>([]);
  const dirty = openDocs.some((doc) => doc.dirty);
  useLayoutEffect(
    () => (dirty ? pinSidePanelDock(conversationId) : undefined),
    [conversationId, dirty]
  );
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [activeRel, setActiveRel] = useState<string | null>(null);
  const [treeGen, setTreeGen] = useState(0);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [searchOpen, setSearchOpen] = useState(false);
  const [draft, setDraft] = useState<null | { parent: string; kind: 'file' | 'dir' }>(null);
  const [renaming, setRenaming] = useState<null | {
    rel: string;
    name: string;
    at: 'tree' | 'tab';
  }>(null);
  const [confirmDelete, setConfirmDelete] = useState<null | { rel: string; name: string }>(null);
  const [copiedRel, setCopiedRel] = useState<string | null>(null);
  const [imageDimensions, setImageDimensions] = useState<ImageDimensions | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);
  const project = useSettingsStore((s) => s.projects.find((p) => p.id === projectId));
  const local = project?.kind !== 'ssh';
  const designEnabled = useSettingsStore((s) => s.designEnabled);
  const designAvailable = local && designEnabled;
  const openDocsRef = useRef(openDocs);
  openDocsRef.current = openDocs;
  const activeRelRef = useRef(activeRel);
  activeRelRef.current = activeRel;
  /** 待跳转行：目标文件的编辑器挂上后消费 */
  const pendingLineRef = useRef<{ rel: string; line: number } | null>(null);
  const attachedEditorRef = useRef<{ rel: string; editor: Editor<undefined> } | null>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  /** 重命名/删除留痕：让 rename/delete 期间已在途的 read/write 不再复活失效路径 */
  const opEpochRef = useRef(0);
  const mutationsRef = useRef<RelMutation[]>([]);
  const recordMutation = useCallback((rel: string) => {
    opEpochRef.current += 1;
    mutationsRef.current.push({ epoch: opEpochRef.current, rel });
    if (mutationsRef.current.length > 200) mutationsRef.current.splice(0, 100);
  }, []);

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip || !activeRel) return;
    const tab = strip.querySelector(`[data-file-tab="${CSS.escape(activeRel)}"]`);
    tab?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeRel]);

  useEffect(() => {
    let alive = true;
    ensureHighlighter().then(() => {
      if (alive) setHighlighterReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const applyDisk = useCallback((rel: string, content: string) => {
    setOpenDocs((docs) =>
      docs.map((doc) => (doc.rel === rel ? refreshWorkspaceDocument(doc, content) : doc))
    );
  }, []);

  const applyDiskImage = useCallback((rel: string, dataUrl: string) => {
    setOpenDocs((docs) =>
      docs.map((doc) =>
        doc.rel === rel
          ? doc.imageDataUrl === dataUrl && !doc.tooLarge && !doc.conflict
            ? doc
            : { ...doc, imageDataUrl: dataUrl, tooLarge: false, conflict: false }
          : doc
      )
    );
  }, []);

  const failToast = useCallback(
    (error?: string) => {
      addToast({
        title: t(
          error === 'exists'
            ? 'A file or folder with that name already exists.'
            : error === 'invalid-name'
              ? 'Invalid name.'
              : 'Could not complete the file action.'
        ),
      });
    },
    [t]
  );

  const loadSvgSource = useCallback(
    async (rel: string) => {
      const epoch = opEpochRef.current;
      const result = await readFile(rel);
      if (!result || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
      if (!result.ok) {
        if (result.error !== 'too-large') {
          failToast(result.error);
          return;
        }
        setOpenDocs((docs) =>
          docs.map((doc) =>
            doc.rel === rel ? { ...doc, tooLarge: true, viewMode: 'source' } : doc
          )
        );
        return;
      }
      setOpenDocs((docs) =>
        docs.map((doc) =>
          doc.rel === rel
            ? {
                ...doc,
                contents: result.content,
                draft: result.content,
                version: doc.version + 1,
                dirty: false,
                conflict: false,
                tooLarge: false,
                textLoaded: true,
                viewMode: 'source',
              }
            : doc
        )
      );
    },
    [failToast, readFile]
  );

  const openFile = useCallback(
    async (rel: string, viewMode?: 'source' | 'preview') => {
      const existing = openDocsRef.current.find((doc) => doc.rel === rel);
      if (existing) {
        if (existing.imageOnly) {
          setActiveRel(rel);
          return;
        }
        if (viewMode === 'source' && isSvgRel(rel) && existing.textLoaded === false) {
          setActiveRel(rel);
          await loadSvgSource(rel);
          return;
        }
        if (viewMode === 'preview' && isSvgRel(rel) && !existing.imageDataUrl) {
          setActiveRel(rel);
          const epoch = opEpochRef.current;
          const imgResult = await readImageFile(rel);
          if (!imgResult || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
          if (!imgResult.ok) {
            failToast(imgResult.error);
            return;
          }
          setOpenDocs((docs) =>
            docs.map((doc) =>
              doc.rel === rel
                ? { ...doc, imageDataUrl: imgResult.dataUrl, tooLarge: false, viewMode: 'preview' }
                : doc
            )
          );
          return;
        }
        if (viewMode) {
          setOpenDocs((docs) => docs.map((doc) => (doc.rel === rel ? { ...doc, viewMode } : doc)));
        }
        setActiveRel(rel);
        return;
      }
      if (designAvailable && isDesignPreviewRel(rel)) {
        // Never run a share archive through workspaceFiles.read (UTF-8/editor path).
        setOpenDocs((docs) =>
          docs.some((doc) => doc.rel === rel)
            ? docs
            : [
                ...docs,
                {
                  rel,
                  contents: '',
                  draft: '',
                  version: 0,
                  dirty: false,
                  conflict: false,
                  designPreview: true,
                  textLoaded: false,
                },
              ]
        );
        setActiveRel(rel);
        return;
      }
      if (isRasterImageRel(rel)) {
        const epoch = opEpochRef.current;
        const imgResult = await readImageFile(rel);
        if (!imgResult || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
        if (!imgResult.ok) {
          if (imgResult.error !== 'too-large') {
            failToast(imgResult.error);
            return;
          }
          setOpenDocs((docs) =>
            docs.some((doc) => doc.rel === rel)
              ? docs
              : [
                  ...docs,
                  {
                    rel,
                    contents: '',
                    draft: '',
                    version: 0,
                    dirty: false,
                    conflict: false,
                    tooLarge: true,
                    imageOnly: true,
                    textLoaded: false,
                  },
                ]
          );
          setActiveRel(rel);
          return;
        }
        setOpenDocs((docs) =>
          docs.some((doc) => doc.rel === rel)
            ? docs
            : [
                ...docs,
                {
                  rel,
                  contents: '',
                  draft: '',
                  version: 0,
                  dirty: false,
                  conflict: false,
                  imageOnly: true,
                  imageDataUrl: imgResult.dataUrl,
                  textLoaded: false,
                },
              ]
        );
        setActiveRel(rel);
        if (mounted.current) void window.electronAPI.workspaceFiles.watchStart({ ...req, rel });
        return;
      }
      const defaultPluginViewer =
        viewMode === undefined
          ? pluginFileViewersFor(rel, pluginViewers).find((viewer) => viewer.default)
          : undefined;
      if (isSvgRel(rel) && viewMode !== 'source' && !defaultPluginViewer) {
        const epoch = opEpochRef.current;
        const imgResult = await readImageFile(rel);
        if (!imgResult || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
        if (imgResult.ok) {
          setOpenDocs((docs) =>
            docs.some((doc) => doc.rel === rel)
              ? docs
              : [
                  ...docs,
                  {
                    rel,
                    contents: '',
                    draft: '',
                    version: 0,
                    dirty: false,
                    conflict: false,
                    imageDataUrl: imgResult.dataUrl,
                    textLoaded: false,
                    viewMode: 'preview',
                  },
                ]
          );
          setActiveRel(rel);
          if (mounted.current) void window.electronAPI.workspaceFiles.watchStart({ ...req, rel });
          return;
        }
        if (imgResult.error === 'too-large') {
          setOpenDocs((docs) =>
            docs.some((doc) => doc.rel === rel)
              ? docs
              : [
                  ...docs,
                  {
                    rel,
                    contents: '',
                    draft: '',
                    version: 0,
                    dirty: false,
                    conflict: false,
                    tooLarge: true,
                    imageOnly: true,
                    textLoaded: false,
                  },
                ]
          );
          setActiveRel(rel);
          return;
        }
        if (imgResult.error !== 'unsupported') {
          failToast(imgResult.error);
          return;
        }
        // Empty or malformed .svg falls back to the UTF-8 source editor.
      }
      const epoch = opEpochRef.current;
      const result = await readFile(rel);
      if (!result || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
      if (!result.ok) {
        if (result.error !== 'too-large') {
          failToast(result.error);
          return;
        }
        setOpenDocs((docs) =>
          docs.some((doc) => doc.rel === rel)
            ? docs
            : [
                ...docs,
                {
                  rel,
                  contents: '',
                  draft: '',
                  version: 0,
                  dirty: false,
                  conflict: false,
                  tooLarge: true,
                  textLoaded: false,
                },
              ]
        );
        setActiveRel(rel);
        return;
      }
      setOpenDocs((docs) =>
        docs.some((doc) => doc.rel === rel)
          ? docs
          : [
              ...docs,
              {
                rel,
                contents: result.content,
                draft: result.content,
                version: 0,
                dirty: false,
                conflict: false,
                textLoaded: true,
                viewMode,
                ...(defaultPluginViewer
                  ? { pluginViewer: fileViewerKey(defaultPluginViewer) }
                  : {}),
              },
            ]
      );
      setActiveRel(rel);
      if (mounted.current) void window.electronAPI.workspaceFiles.watchStart({ ...req, rel });
    },
    [designAvailable, failToast, loadSvgSource, pluginViewers, readFile, readImageFile, req]
  );

  const [confirmClose, setConfirmClose] = useState<null | {
    kind: 'one' | 'others' | 'right' | 'all';
    rel?: string;
  }>(null);

  const closeRels = useCallback(
    (shouldClose: (rel: string) => boolean) => {
      const docs = openDocsRef.current;
      const nextDocs = docs.filter((doc) => !shouldClose(doc.rel));
      for (const doc of docs) {
        if (shouldClose(doc.rel)) {
          void window.electronAPI.workspaceFiles.watchStop({ ...req, rel: doc.rel });
        }
      }
      if (attachedEditorRef.current && shouldClose(attachedEditorRef.current.rel)) {
        attachedEditorRef.current = null;
      }
      setOpenDocs(nextDocs);
      setActiveRel((current) => {
        if (current && nextDocs.some((doc) => doc.rel === current)) return current;
        return nextDocs.at(-1)?.rel ?? null;
      });
    },
    [req]
  );

  const closeFile = useCallback(
    (rel: string) => {
      closeRels((path) => path === rel);
    },
    [closeRels]
  );

  const requestCloseFile = useCallback(
    (rel: string) => {
      const doc = openDocsRef.current.find((item) => item.rel === rel);
      if (doc?.dirty) {
        setConfirmClose({ kind: 'one', rel });
        return;
      }
      closeFile(rel);
    },
    [closeFile]
  );

  useEffect(() => {
    return registerFilesTabCloser(conversationId, () => {
      const rel = activeRelRef.current;
      if (!rel || openDocsRef.current.length === 0) return false;
      requestCloseFile(rel);
      return true;
    });
  }, [conversationId, requestCloseFile]);

  useEffect(() => {
    return () => {
      for (const doc of openDocsRef.current) {
        void window.electronAPI.workspaceFiles.watchStop({ ...req, rel: doc.rel });
      }
    };
  }, [req]);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.electronAPI.workspaceFiles.onChange((event) => {
      if (event.conversationId !== conversationId) return;
      const doc = openDocsRef.current.find((item) => item.rel === event.rel);
      if (!doc || doc.designPreview) return;
      if (doc.imageOnly) {
        void readImageFile(event.rel).then((result) => {
          if (!alive || !result) return;
          if (result.ok) applyDiskImage(event.rel, result.dataUrl);
          else if (result.error === 'too-large') {
            setOpenDocs((docs) =>
              docs.map((item) =>
                item.rel === event.rel
                  ? { ...item, imageDataUrl: undefined, tooLarge: true, conflict: false }
                  : item
              )
            );
          }
        });
        return;
      }
      if (isSvgRel(event.rel) && (doc.viewMode === 'preview' || doc.imageDataUrl)) {
        void readImageFile(event.rel).then((result) => {
          if (alive && result?.ok) applyDiskImage(event.rel, result.dataUrl);
        });
      }
      if (doc.textLoaded !== false) {
        void readFile(event.rel).then((result) => {
          if (alive && result?.ok) applyDisk(event.rel, result.content);
        });
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [applyDisk, applyDiskImage, conversationId, readFile, readImageFile]);

  const running = useSessionsStore((s) => s.conversations[conversationId]?.status === 'running');
  const root = useSessionsStore((s) =>
    sessionWorkspaceCwd(project, conversationId, s.conversations)
  );
  const historyBaseIndex = useSessionsStore(
    (s) => s.conversations[conversationId]?.historyBaseIndex
  );
  const fileMutationRev = useSessionsStore((s) =>
    visible ? (s.conversations[conversationId]?.fileMutationRev ?? 0) : 0
  );
  const completedTimeline = useMemo(() => {
    if (!visible) return null;
    void fileMutationRev;
    const conversation = useSessionsStore.getState().conversations[conversationId];
    return buildTimeline(
      conversation?.messages ?? EMPTY_MESSAGES,
      running,
      conversation?.customEntries ?? [],
      root
    );
  }, [conversationId, fileMutationRev, root, running, visible]);
  // 已完成的 edit/write 路径按次序折成字符串 key（不去重，同文件再改一次 key 也变）
  const editedRelsKey = useMemo(
    () =>
      completedTimeline
        ?.flatMap((item) => {
          if (item.kind !== 'tool' || item.state !== 'ok') return [];
          if (item.name !== 'edit' && item.name !== 'write') return [];
          return item.summary ? [item.summary] : [];
        })
        .join('\n') ?? '',
    [completedTimeline]
  );
  useEffect(() => {
    let alive = true;
    const rels = new Set(editedRelsKey ? editedRelsKey.split('\n') : []);
    for (const rel of rels) {
      const doc = openDocsRef.current.find((item) => item.rel === rel && !item.designPreview);
      if (!doc) continue;
      if (doc.imageOnly) {
        void readImageFile(rel).then((result) => {
          if (alive && result?.ok) applyDiskImage(rel, result.dataUrl);
        });
        continue;
      }
      if (isSvgRel(rel) && (doc.viewMode === 'preview' || doc.imageDataUrl)) {
        void readImageFile(rel).then((result) => {
          if (alive && result?.ok) applyDiskImage(rel, result.dataUrl);
        });
      }
      if (doc.textLoaded !== false) {
        void readFile(rel).then((result) => {
          if (alive && result?.ok) applyDisk(rel, result.content);
        });
      }
    }
    return () => {
      alive = false;
    };
  }, [applyDisk, applyDiskImage, readFile, readImageFile, editedRelsKey]);

  const seenWritesRef = useRef<Set<string> | null>(null);
  const hiddenBeforeBaseline = useRef(false);
  const seenWritesSessionRef = useRef(conversationId);
  const seenWritesEpochRef = useRef(historyBaseIndex);

  const bumpTree = useCallback(() => setTreeGen((n) => n + 1), []);
  useEffect(() => {
    if (workspaceRevision === 0 || workspaceMigrating) return;
    let alive = true;
    bumpTree();
    for (const doc of openDocsRef.current) {
      if (doc.designPreview) continue;
      const rel = fromPreviewKey(doc.rel);
      const epoch = opEpochRef.current;
      if (doc.imageOnly || (isSvgRel(rel) && doc.textLoaded === false)) {
        void readImageFile(rel).then((result) => {
          if (!alive || !result || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
          setOpenDocs((docs) =>
            docs.map((current) => {
              if (current.rel !== doc.rel) return current;
              if (result.ok) {
                return {
                  ...current,
                  imageDataUrl: result.dataUrl,
                  tooLarge: false,
                  conflict: false,
                };
              }
              if (result.error === 'too-large') {
                return {
                  ...current,
                  imageDataUrl: undefined,
                  tooLarge: true,
                  conflict: false,
                };
              }
              return { ...current, conflict: true };
            })
          );
        });
        continue;
      }
      if (isSvgRel(rel) && doc.imageDataUrl) {
        void readImageFile(rel).then((result) => {
          if (!alive || !result || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
          if (result.ok) applyDiskImage(rel, result.dataUrl);
        });
      }
      void readFile(rel).then((result) => {
        if (!alive || !result || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
        setOpenDocs((docs) =>
          docs.map((current) =>
            current.rel === doc.rel
              ? refreshWorkspaceDocument(current, result.ok ? result.content : null)
              : current
          )
        );
      });
    }
    return () => {
      alive = false;
    };
  }, [applyDiskImage, bumpTree, readFile, readImageFile, workspaceMigrating, workspaceRevision]);

  const expandDir = useCallback((rel: string) => {
    if (!rel) return;
    setExpandedDirs((set) => {
      if (set.has(rel)) return set;
      const next = new Set(set);
      next.add(rel);
      return next;
    });
  }, []);

  const expandDirs = useCallback((rels: string[]) => {
    if (rels.length === 0) return;
    setExpandedDirs((set) => {
      let changed = false;
      const next = new Set(set);
      for (const rel of rels) {
        if (!rel || next.has(rel)) continue;
        next.add(rel);
        changed = true;
      }
      return changed ? next : set;
    });
  }, []);

  useEffect(() => {
    const conversation = useSessionsStore.getState().conversations[conversationId];
    const epoch = historyBaseIndex;
    if (seenWritesSessionRef.current !== conversationId || seenWritesEpochRef.current !== epoch) {
      seenWritesSessionRef.current = conversationId;
      seenWritesEpochRef.current = epoch;
      seenWritesRef.current = null;
    }
    if (!completedTimeline) {
      hiddenBeforeBaseline.current = seenWritesRef.current === null;
      return;
    }
    const { refreshRels, nextSeen } = applyCompletedWrites(
      completedTimeline,
      seenWritesRef.current,
      hasAuthoritativeMessages(conversation?.messages ?? [])
    );
    // 首次隐藏挂载时目录树已读盘，尚未建立 write 基线。补读目录，不展开历史路径。
    if (hiddenBeforeBaseline.current && nextSeen) {
      hiddenBeforeBaseline.current = false;
      if (nextSeen.size > 0) bumpTree();
    }
    seenWritesRef.current = nextSeen;
    if (refreshRels.length === 0) return;
    expandDirs(refreshRels.flatMap(ancestorDirs));
    bumpTree();
  }, [bumpTree, completedTimeline, conversationId, expandDirs, historyBaseIndex]);

  const toggleDir = useCallback((rel: string) => {
    setExpandedDirs((set) => {
      const next = new Set(set);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  }, []);

  const handleNewFile = useCallback(
    (parent: string) => {
      expandDir(parent);
      setDraft({ parent, kind: 'file' });
    },
    [expandDir]
  );

  const handleNewFolder = useCallback(
    (parent: string) => {
      expandDir(parent);
      setDraft({ parent, kind: 'dir' });
    },
    [expandDir]
  );

  const openPreview = useCallback(
    async (rel: string, allowSourceToggle = false) => {
      if (designAvailable && isDesignPreviewRel(rel)) {
        await openFile(rel);
        return;
      }
      if (allowSourceToggle) {
        await openFile(rel, 'preview');
        return;
      }
      const key = toPreviewKey(rel);
      const existing = openDocsRef.current.find((doc) => doc.rel === key);
      if (existing) {
        setActiveRel(key);
        return;
      }
      const epoch = opEpochRef.current;
      const result = await readFile(rel);
      if (!result || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
      if (!result.ok) {
        failToast(result.error);
        return;
      }
      setOpenDocs((docs) => [
        ...docs,
        {
          rel: key,
          contents: result.content,
          draft: result.content,
          version: 0,
          dirty: false,
          conflict: false,
          preview: true,
        },
      ]);
      setActiveRel(key);
    },
    [designAvailable, failToast, readFile, openFile]
  );

  useEffect(
    () =>
      registerFilesOpener(conversationId, (rel, line, viewer) => {
        pendingLineRef.current = line ? { rel, line } : null;
        const attached = attachedEditorRef.current;
        const doc = openDocsRef.current.find((item) => item.rel === rel);
        if (
          line &&
          attached?.rel === rel &&
          activeRelRef.current === rel &&
          doc?.viewMode !== 'preview'
        ) {
          pendingLineRef.current = null;
          attached.editor.focus({ lineNumber: line });
          return;
        }
        if (viewer === 'markdown' && !line) void openPreview(rel, true);
        else void openFile(rel, line || !isSvgRel(rel) ? 'source' : undefined);
      }),
    [conversationId, openFile, openPreview]
  );

  const resolvePreviewImage = useCallback(
    (rel: string) =>
      window.electronAPI.workspaceFiles
        .readImage({ ...req, rel })
        .then((result) => (result.ok ? result.dataUrl : null)),
    [req]
  );

  const resolveRemotePreviewImage = useCallback(
    (url: string) =>
      window.electronAPI.workspaceFiles
        .fetchRemoteImage({ ...req, url })
        .then((result) => (result.ok ? result.dataUrl : null)),
    [req]
  );

  const openInBrowser = useCallback(
    async (rel: string) => {
      const resolved = await window.electronAPI.workspaceFiles.absPath({ ...req, rel });
      if (!resolved.ok || !resolved.local || !resolved.fileUrl) {
        failToast(resolved.ok ? 'unsupported' : resolved.error);
        return;
      }
      const tabId = workspaceBrowserTabId(conversationId, rel);
      addSidePanelBrowser({ conversationId, tabId, title: fileName(rel) });
      const result = await window.electronAPI.browser.navigate(
        tabId,
        conversationId,
        resolved.fileUrl
      );
      if (!result.ok) failToast(result.error);
    },
    [conversationId, failToast, req]
  );

  const revealFile = useCallback(
    (rel: string) => {
      void window.electronAPI.workspaceFiles
        .reveal({ ...req, rel: fromPreviewKey(rel) })
        .then((result) => {
          if (!result.ok) failToast(result.error);
        });
    },
    [failToast, req]
  );

  const openDesign = useCallback(
    (rel: string) => {
      void openDesignDirectory(conversationId, rel).catch(() => failToast());
    },
    [conversationId, failToast]
  );

  const save = useCallback(
    async (rel: string) => {
      if (useSessionsStore.getState().conversations[conversationId]?.workspaceMigrating) {
        addToast({
          type: 'error',
          title: t('Wait for the workspace operation to finish before saving.'),
        });
        return;
      }
      const doc = openDocsRef.current.find((item) => item.rel === rel);
      if (
        !doc ||
        doc.preview ||
        doc.designPreview ||
        doc.imageOnly ||
        doc.tooLarge ||
        doc.textLoaded === false
      )
        return;
      const content = doc.draft;
      const epoch = opEpochRef.current;
      const result = await window.electronAPI.workspaceFiles.write({ ...req, rel, content });
      // rel 在写盘期间被重命名/删除：结果已过期，别把陈旧路径标记为「已保存」
      if (wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
      if (!result.ok) {
        failToast(result.error);
        return;
      }
      setOpenDocs((docs) =>
        docs.map((item) =>
          item.rel === rel
            ? { ...item, contents: content, dirty: item.draft !== content, conflict: false }
            : item
        )
      );
      if (isSvgRel(rel)) {
        void readImageFile(rel).then((img) => {
          if (img?.ok && !wasPathInvalidated(mutationsRef.current, rel, epoch)) {
            applyDiskImage(rel, img.dataUrl);
          }
        });
      }
    },
    [applyDiskImage, conversationId, failToast, readImageFile, req, t]
  );

  const toggleDocViewMode = useCallback(
    async (rel: string) => {
      const doc = openDocsRef.current.find((item) => item.rel === rel);
      if (!doc || doc.imageOnly) return;
      const next = toggleViewMode(doc.viewMode);
      if (isSvgRel(rel)) {
        if (next === 'source' && doc.textLoaded === false) {
          await loadSvgSource(rel);
          return;
        }
        if (next === 'preview') {
          const epoch = opEpochRef.current;
          const imgResult = await readImageFile(rel);
          if (!imgResult || wasPathInvalidated(mutationsRef.current, rel, epoch)) return;
          if (!imgResult.ok) {
            failToast(imgResult.error);
            return;
          }
          setOpenDocs((docs) =>
            docs.map((item) =>
              item.rel === rel
                ? {
                    ...item,
                    imageDataUrl: imgResult.dataUrl,
                    tooLarge: false,
                    viewMode: 'preview',
                  }
                : item
            )
          );
          return;
        }
      }
      setOpenDocs((docs) =>
        docs.map((item) => (item.rel === rel ? { ...item, viewMode: next } : item))
      );
    },
    [failToast, loadSvgSource, readImageFile]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      if (!activeRel) return;
      event.preventDefault();
      void save(activeRel);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeRel, save]);

  const active = openDocs.find((doc) => doc.rel === activeRel) ?? null;
  const availableViewers = active ? pluginFileViewersFor(active.rel, pluginViewers) : [];
  const pluginViewer = availableViewers.find(
    (viewer) => fileViewerKey(viewer) === active?.pluginViewer
  );
  const showingImagePreview = Boolean(
    active &&
      !active.designPreview &&
      !active.tooLarge &&
      !pluginViewer &&
      !active.preview &&
      active.imageDataUrl &&
      (active.imageOnly || (isSvgRel(active.rel) && active.viewMode === 'preview'))
  );
  const previewInBrowser = local && active != null && isHtmlRel(active.rel);
  const showingInlinePreview =
    !previewInBrowser &&
    (showingImagePreview || (active?.viewMode === 'preview' && isMarkdownRel(active.rel)));
  const canToggleInlinePreview = Boolean(
    active &&
      !active.preview &&
      !active.imageOnly &&
      ((!active.tooLarge && isMarkdownRel(active.rel)) ||
        (isSvgRel(active.rel) && (!active.tooLarge || Boolean(active.imageDataUrl))))
  );
  const previewLabel = t(showingInlinePreview ? 'View Source' : 'Preview');
  const htmlTitle =
    active && !active.tooLarge && isHtmlRel(active.rel) ? extractHtmlTitle(active.draft) : null;
  const breadcrumbs = active ? fileBreadcrumbs(active.rel) : [];
  const isSourceEditor = Boolean(
    active &&
      !active.designPreview &&
      !active.tooLarge &&
      !active.imageOnly &&
      !showingImagePreview &&
      !pluginViewer &&
      !active.preview &&
      !(active.viewMode === 'preview' && isMarkdownRel(active.rel))
  );
  const docKey =
    active && isSourceEditor ? `${conversationId}\0${active.rel}:${active.version}` : null;
  const activeFileRef = useRef<{
    docKey: string;
    file: {
      name: string;
      contents: string;
      lang: ReturnType<typeof fileLanguage>;
      cacheKey: string;
    };
  } | null>(null);
  if (docKey && active) {
    if (activeFileRef.current?.docKey !== docKey) {
      const contents = active.draft;
      activeFileRef.current = {
        docKey,
        file: {
          name: fileName(active.rel),
          contents,
          lang: fileLanguage(active.rel),
          cacheKey: fileHighlightCacheKey(conversationId, active.rel, active.version, contents),
        },
      };
    }
  } else {
    activeFileRef.current = null;
  }
  const activeFile = activeFileRef.current?.file ?? null;
  const [primedCacheKey, setPrimedCacheKey] = useState<string | null>(null);
  const isCachedInPool = Boolean(
    workerWorking && activeFile && workerPool?.getFileResultCache(activeFile)
  );
  const editReady = Boolean(
    activeFile && (!workerWorking || isCachedInPool || primedCacheKey === activeFile.cacheKey)
  );
  useEffect(() => {
    if (!workerWorking || !workerPool || !activeFile || isCachedInPool) return;
    let alive = true;
    const key = activeFile.cacheKey;
    void workerPool.primeFileHighlightCache(activeFile).then(
      () => {
        if (alive) setPrimedCacheKey(key);
      },
      () => {
        if (alive) setPrimedCacheKey(key);
      }
    );
    return () => {
      alive = false;
    };
  }, [activeFile, isCachedInPool, workerPool, workerWorking]);
  const virtualizerContainerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!active || !isSourceEditor || editReady) return;
    const pending = pendingLineRef.current;
    if (!pending || pending.rel !== active.rel) return;
    const scroller = virtualizerContainerRef.current?.firstElementChild as HTMLElement | null;
    if (scroller) {
      scroller.scrollTop = Math.max(0, (pending.line - 1) * 20 - 120);
    }
  }, [active, editReady, isSourceEditor]);

  const toggleWordWrap = useCallback(() => {
    setWordWrap((prev) => {
      const next = !prev;
      writeWordWrapPreference(next);
      return next;
    });
  }, []);

  useEffect(() => {
    void activeRel;
    setImageDimensions(null);
  }, [activeRel]);

  const copyActiveContents = useCallback(async () => {
    if (!active || active.tooLarge) return;
    if (showingImagePreview) {
      if (!active.imageOnly || !active.imageDataUrl) return;
      try {
        await copyImageToClipboard(active.imageDataUrl);
        setCopiedRel(active.rel);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedRel(null);
          copyTimerRef.current = null;
        }, 1500);
      } catch (error: unknown) {
        addToast({
          type: 'error',
          title: t('Could not copy image'),
          description: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    const text = active.preview ? active.contents : active.draft;
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedRel(active.rel);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedRel(null);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      failToast();
    }
  }, [active, failToast, showingImagePreview, t]);
  const editOptions = useMemo<EditorOptions<undefined>>(
    () => ({
      enabledSelectionAction: true,
      renderSelectionAction(ctx) {
        const button = document.createElement('button');
        button.type = 'button';
        button.style.cssText =
          'appearance:none;border:0;margin:0;background:transparent;padding:2px 8px;font:inherit;font-size:calc(12rem/14);font-weight:500;line-height:calc(20rem/14);cursor:pointer;color:inherit;border-radius:6px';
        button.textContent = t('Send to conversation');
        button.addEventListener('mouseenter', () => {
          button.style.background = 'color-mix(in lab, currentColor 8%, transparent)';
        });
        button.addEventListener('mouseleave', () => {
          button.style.background = 'transparent';
        });
        button.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => {
          const text = ctx.getSelectionText().trim();
          const rel = activeRelRef.current;
          if (!text || !rel) {
            ctx.close();
            return;
          }
          const start = ctx.selection.start.line + 1;
          let end = ctx.selection.end.line + 1;
          if (ctx.selection.end.character === 0 && end > start) end -= 1;
          const loc = start === end ? `L${start}` : `L${start}-L${end}`;
          insertComposerMention({
            kind: 'file',
            id: `${rel}#${loc}`,
            label: `${fileName(rel)}#${loc}`,
            relativePath: `${rel}#${loc}`,
          });
          requestFocusComposer();
          ctx.close();
        });
        return button;
      },
      onChange(file) {
        const rel = activeRelRef.current;
        if (!rel) return;
        const next = file.contents;
        setOpenDocs((docs) =>
          docs.map((doc) =>
            doc.rel === rel ? { ...doc, draft: next, dirty: next !== doc.contents } : doc
          )
        );
      },
      onAttach(editor) {
        const rel = activeRelRef.current;
        if (!rel) return;
        attachedEditorRef.current = { rel, editor };
        const pending = pendingLineRef.current;
        if (pending?.rel !== rel) return;
        pendingLineRef.current = null;
        editor.focus({ lineNumber: pending.line });
      },
    }),
    [t]
  );

  const commitRename = useCallback(
    async (rel: string, name: string) => {
      const result = await window.electronAPI.workspaceFiles.rename({
        ...req,
        rel,
        name,
      });
      if (!result.ok) {
        failToast(result.error);
        return;
      }
      setRenaming(null);
      const toRel = result.rel;
      if (toRel && mounted.current) {
        recordMutation(rel);
        for (const doc of openDocsRef.current) {
          if (doc.preview || doc.designPreview || doc.tooLarge) continue;
          const nextRel = remapRelForRename(doc.rel, rel, toRel);
          if (nextRel == null) continue;
          void window.electronAPI.workspaceFiles.watchStop({ ...req, rel: doc.rel });
          void window.electronAPI.workspaceFiles.watchStart({ ...req, rel: nextRel });
        }
        setOpenDocs((docs) =>
          docs.map((doc) => {
            const nextRel = remapRelForRename(doc.rel, rel, toRel);
            return nextRel == null ? doc : { ...doc, rel: nextRel };
          })
        );
        setActiveRel((cur) => (cur == null ? cur : (remapRelForRename(cur, rel, toRel) ?? cur)));
        setExpandedDirs((set) => {
          let changed = false;
          const next = new Set<string>();
          for (const dirRel of set) {
            const mapped = remapRelForRename(dirRel, rel, toRel) ?? dirRel;
            if (mapped !== dirRel) changed = true;
            next.add(mapped);
          }
          return changed ? next : set;
        });
      }
      bumpTree();
    },
    [bumpTree, failToast, recordMutation, req]
  );

  return (
    <EditProvider createEditor={createEditor}>
      <div className="flex h-full min-h-0 bg-panel">
        <div className="flex w-[40%] min-w-[140px] max-w-[224px] shrink-0 flex-col overflow-hidden border-r border-line text-[calc(12rem/14)]">
          <div className="flex h-[calc(36rem/14)] shrink-0 items-center justify-end gap-0.5 border-b border-line px-1">
            {project && (
              <span className="mr-auto min-w-0 truncate pl-2 text-[calc(11rem/14)] text-muted-foreground">
                {projectDisplayName(project)}
              </span>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setSearchOpen((open) => !open)}
              aria-label={t('Search')}
              aria-pressed={searchOpen}
            >
              <Search />
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={bumpTree} aria-label={t('Refresh')}>
              <RefreshCw />
            </Button>
          </div>
          {searchOpen ? (
            <FilesSearchPane
              conversationId={conversationId}
              projectId={projectId}
              onOpenFile={(rel) => void openFile(rel)}
              onClose={() => setSearchOpen(false)}
              menu={{
                local,
                onPreview: (rel) => void openPreview(rel),
                onBrowser: (rel) => void openInBrowser(rel),
                onCopyPath: (rel) =>
                  void window.electronAPI.workspaceFiles.copyPath({
                    ...req,
                    rel,
                    mode: 'absolute',
                  }),
                onCopyRel: (rel) =>
                  void window.electronAPI.workspaceFiles.copyPath({
                    ...req,
                    rel,
                    mode: 'relative',
                  }),
                onCopyFile: (rel) =>
                  void window.electronAPI.workspaceFiles
                    .copyFile({ ...req, rel })
                    .then((result) => {
                      if (!result.ok) failToast(result.error);
                    }),
                onReveal: revealFile,
                onNewFile: (parent) => {
                  setSearchOpen(false);
                  expandDirs(ancestorDirs(parent));
                  handleNewFile(parent);
                },
                onNewFolder: (parent) => {
                  setSearchOpen(false);
                  expandDirs(ancestorDirs(parent));
                  handleNewFolder(parent);
                },
                onRename: (rel, name) => {
                  setSearchOpen(false);
                  expandDirs(ancestorDirs(rel));
                  setRenaming({ rel, name, at: 'tree' });
                },
                onDelete: (rel, name) => setConfirmDelete({ rel, name }),
                onSend: (rel, name) => {
                  insertComposerMention({
                    kind: 'file',
                    id: rel,
                    label: name,
                    relativePath: rel,
                  });
                },
              }}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <FileTreeMenu
                target={{ kind: 'blank' }}
                local={local}
                onNewFile={handleNewFile}
                onNewFolder={handleNewFolder}
                onCopyPath={() => undefined}
                onCopyRel={() => undefined}
              >
                <div className="min-h-full">
                  <FileTree
                    rel=""
                    depth={0}
                    conversationId={conversationId}
                    projectId={projectId}
                    treeEpoch={treeGen}
                    activeRel={activeRel}
                    draft={draft}
                    renaming={renaming}
                    local={local}
                    onDesignCanvas={designAvailable ? openDesign : undefined}
                    expandedDirs={expandedDirs}
                    onToggleDir={toggleDir}
                    onOpen={openFile}
                    onPreview={openPreview}
                    onBrowser={openInBrowser}
                    onCopyPath={(rel) =>
                      void window.electronAPI.workspaceFiles.copyPath({
                        ...req,
                        rel,
                        mode: 'absolute',
                      })
                    }
                    onCopyRel={(rel) =>
                      void window.electronAPI.workspaceFiles.copyPath({
                        ...req,
                        rel,
                        mode: 'relative',
                      })
                    }
                    onCopyFile={(rel) =>
                      void window.electronAPI.workspaceFiles.copyFile({ ...req, rel }).then((r) => {
                        if (!r.ok) failToast(r.error);
                      })
                    }
                    onReveal={revealFile}
                    onNewFile={handleNewFile}
                    onNewFolder={handleNewFolder}
                    onRenameStart={(rel, name) => setRenaming({ rel, name, at: 'tree' })}
                    onDelete={(rel, name) => setConfirmDelete({ rel, name })}
                    onDraftCancel={() => setDraft(null)}
                    onRenameCancel={() => setRenaming(null)}
                    onDraftCommit={async (parent, kind, name) => {
                      const api =
                        kind === 'dir'
                          ? window.electronAPI.workspaceFiles.mkdir
                          : window.electronAPI.workspaceFiles.createFile;
                      const result = await api({ ...req, rel: parent || undefined, name });
                      if (!result.ok) {
                        failToast(result.error);
                        return;
                      }
                      setDraft(null);
                      bumpTree();
                      if (kind === 'file' && result.rel) void openFile(result.rel);
                    }}
                    onRenameCommit={(rel, name) => void commitRename(rel, name)}
                  />
                </div>
              </FileTreeMenu>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          {openDocs.length > 0 && (
            <div
              ref={tabStripRef}
              role="tablist"
              className="flex h-[calc(36rem/14)] shrink-0 items-stretch overflow-x-auto border-b border-line"
            >
              {openDocs.map((doc) => {
                const renamingHere =
                  renaming?.rel === doc.rel && renaming.at === 'tab' && !doc.preview;
                const tab = (
                  <div
                    role="tab"
                    tabIndex={0}
                    aria-selected={doc.rel === activeRel}
                    data-file-tab={doc.rel}
                    className={cn(
                      'flex cursor-pointer items-center gap-1.5 border-r border-line px-3 text-[calc(12rem/14)] select-none',
                      doc.rel === activeRel
                        ? 'bg-selection font-medium text-selection-foreground'
                        : 'text-muted-foreground hover:bg-accent/50'
                    )}
                    onClick={() => {
                      if (!renamingHere) setActiveRel(doc.rel);
                    }}
                    onKeyDown={(event) => {
                      if (renamingHere) return;
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setActiveRel(doc.rel);
                      }
                    }}
                    onDoubleClick={(event) => {
                      if (doc.preview) return;
                      event.preventDefault();
                      event.stopPropagation();
                      setRenaming({ rel: doc.rel, name: fileName(doc.rel), at: 'tab' });
                    }}
                  >
                    {!renamingHere && (
                      <FileTypeIcon
                        name={doc.preview ? fromPreviewKey(doc.rel) : doc.rel}
                        className="size-3.5 shrink-0"
                      />
                    )}
                    {renamingHere ? (
                      <NameDraft
                        depth={0}
                        kind="file"
                        variant="tab"
                        initial={renaming.name}
                        onCancel={() => setRenaming(null)}
                        onCommit={(name) => void commitRename(doc.rel, name)}
                      />
                    ) : (
                      <span className="max-w-36 truncate">
                        {fileName(doc.preview ? fromPreviewKey(doc.rel) : doc.rel)}
                        {doc.preview ? ` ${t('Preview')}` : ''}
                        {doc.dirty ? '*' : ''}
                      </span>
                    )}
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={(event) => {
                        event.stopPropagation();
                        requestCloseFile(doc.rel);
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
                return (
                  <ContextMenu key={doc.rel}>
                    <ContextMenuTrigger render={tab as ReactElement<Record<string, unknown>>} />
                    <ContextMenuPopup className="min-w-40">
                      {!doc.preview && (
                        <ContextMenuItem
                          onClick={() =>
                            setRenaming({ rel: doc.rel, name: fileName(doc.rel), at: 'tab' })
                          }
                        >
                          {t('Rename')}
                        </ContextMenuItem>
                      )}
                      {local && (
                        <ContextMenuItem onClick={() => revealFile(doc.rel)}>
                          {t(revealLabel())}
                        </ContextMenuItem>
                      )}
                      <ContextMenuItem onClick={() => requestCloseFile(doc.rel)}>
                        {t('Close')}
                      </ContextMenuItem>
                      <ContextMenuItem
                        onClick={() => {
                          const docs = openDocsRef.current;
                          const keep = doc.rel;
                          const dirtyOthers = docs.some((item) => item.rel !== keep && item.dirty);
                          closeRels(
                            (path) =>
                              path !== keep && !docs.find((item) => item.rel === path)?.dirty
                          );
                          if (dirtyOthers) setConfirmClose({ kind: 'others', rel: keep });
                        }}
                      >
                        {t('Close others')}
                      </ContextMenuItem>
                      <ContextMenuItem
                        onClick={() => {
                          const docs = openDocsRef.current;
                          const targets = idsToClose(
                            docs.map((item) => item.rel),
                            doc.rel,
                            'right'
                          );
                          const dirty = targets.some(
                            (id) => docs.find((item) => item.rel === id)?.dirty
                          );
                          closeRels(
                            (path) =>
                              targets.includes(path) &&
                              !docs.find((item) => item.rel === path)?.dirty
                          );
                          if (dirty) setConfirmClose({ kind: 'right', rel: doc.rel });
                        }}
                      >
                        {t('Close tabs to the right')}
                      </ContextMenuItem>
                      <ContextMenuItem
                        onClick={() => {
                          const docs = openDocsRef.current;
                          closeRels((path) => !docs.find((item) => item.rel === path)?.dirty);
                        }}
                      >
                        {t('Close saved')}
                      </ContextMenuItem>
                      <ContextMenuItem
                        onClick={() => {
                          const docs = openDocsRef.current;
                          const anyDirty = docs.some((item) => item.dirty);
                          closeRels((path) => !docs.find((item) => item.rel === path)?.dirty);
                          if (anyDirty) setConfirmClose({ kind: 'all' });
                        }}
                      >
                        {t('Close all')}
                      </ContextMenuItem>
                      <ContextMenuItem onClick={() => closeRels((path) => path !== doc.rel)}>
                        {t('Force close others')}
                      </ContextMenuItem>
                      <ContextMenuItem onClick={() => closeRels(() => true)}>
                        {t('Force close all')}
                      </ContextMenuItem>
                    </ContextMenuPopup>
                  </ContextMenu>
                );
              })}
            </div>
          )}
          {active && !active.designPreview && (
            <div className="flex h-[calc(34rem/14)] shrink-0 items-center justify-between gap-2 border-b border-line bg-muted/20 px-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <nav
                  aria-label="Breadcrumb"
                  data-slot="files-breadcrumb"
                  title={fromPreviewKey(active.rel)}
                  className="flex min-w-0 items-center gap-1 overflow-hidden text-[calc(11rem/14)] text-muted-foreground"
                >
                  {breadcrumbs.map((segment, index) => {
                    const last = index === breadcrumbs.length - 1;
                    const pathKey = breadcrumbs.slice(0, index + 1).join('/');
                    return (
                      <span key={pathKey} className="flex min-w-0 items-center gap-1">
                        {index > 0 && <ChevronRight className="size-3 shrink-0 opacity-60" />}
                        <span className={cn('truncate', last && 'font-medium text-foreground')}>
                          {segment}
                        </span>
                      </span>
                    );
                  })}
                </nav>
                {htmlTitle && (
                  <>
                    <span className="shrink-0 text-muted-foreground/50" aria-hidden>
                      ·
                    </span>
                    <span
                      data-slot="files-html-title"
                      title={htmlTitle}
                      className="min-w-0 truncate text-[calc(11rem/14)] text-muted-foreground"
                    >
                      {htmlTitle}
                    </span>
                  </>
                )}
                {showingImagePreview && imageDimensions && (
                  <>
                    <span className="shrink-0 text-muted-foreground/50" aria-hidden>
                      ·
                    </span>
                    <span
                      data-slot="files-image-dimensions"
                      className="shrink-0 text-[calc(11rem/14)] tabular-nums text-muted-foreground"
                    >
                      {imageDimensions.width} × {imageDimensions.height}
                    </span>
                  </>
                )}
                {!active.preview &&
                  !active.tooLarge &&
                  !active.imageOnly &&
                  availableViewers.length > 0 && (
                    <select
                      aria-label={t('File viewer')}
                      className="ml-1 h-6 max-w-48 shrink-0 rounded border border-border/70 bg-background px-1.5 text-[calc(11rem/14)]"
                      value={pluginViewer ? fileViewerKey(pluginViewer) : ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        setOpenDocs((docs) =>
                          docs.map((doc) =>
                            doc.rel === active.rel
                              ? { ...doc, pluginViewer: value || undefined }
                              : doc
                          )
                        );
                      }}
                    >
                      <option value="">{t('View Source')}</option>
                      {availableViewers.map((viewer) => (
                        <option key={fileViewerKey(viewer)} value={fileViewerKey(viewer)}>
                          {viewer.title} · {viewer.pluginName}
                        </option>
                      ))}
                    </select>
                  )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {active.dirty && !active.preview && !active.tooLarge && !active.imageOnly && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={workspaceMigrating}
                    onClick={() => void save(active.rel)}
                  >
                    {t('Save')}
                  </Button>
                )}
                {!active.tooLarge && (!showingImagePreview || active.imageOnly) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t(showingImagePreview ? 'Copy image' : 'Copy file contents')}
                    title={
                      copiedRel === active.rel
                        ? t(showingImagePreview ? 'Image copied' : 'Copied')
                        : t(showingImagePreview ? 'Copy image' : 'Copy file contents')
                    }
                    onClick={() => void copyActiveContents()}
                  >
                    {copiedRel === active.rel ? (
                      <Check className="size-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                  </Button>
                )}
                {!active.tooLarge && !active.preview && !showingInlinePreview && !pluginViewer && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className={cn(wordWrap && 'bg-accent text-foreground')}
                    aria-label={t('Word wrap')}
                    aria-pressed={wordWrap}
                    title={t('Word wrap')}
                    onClick={toggleWordWrap}
                  >
                    <WrapText className="size-3.5" />
                  </Button>
                )}
                {!active.preview && (previewInBrowser || canToggleInlinePreview) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label={previewLabel}
                    title={previewInBrowser ? t('Open in Built-in Browser') : undefined}
                    onClick={() => {
                      if (previewInBrowser) void openInBrowser(active.rel);
                      else void toggleDocViewMode(active.rel);
                    }}
                  >
                    {showingInlinePreview ? (
                      <Code2 className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                    {previewLabel}
                  </Button>
                )}
                {local && !active.preview && (
                  <FileExternalOpenButton
                    conversationId={conversationId}
                    projectId={projectId}
                    rel={active.rel}
                    variant={isHtmlRel(active.rel) ? 'split' : 'menu'}
                    onReveal={() => revealFile(active.rel)}
                    onCopyPath={() =>
                      void window.electronAPI.workspaceFiles.copyPath({
                        ...req,
                        rel: active.rel,
                        mode: 'absolute',
                      })
                    }
                    onCopyRel={() =>
                      void window.electronAPI.workspaceFiles.copyPath({
                        ...req,
                        rel: active.rel,
                        mode: 'relative',
                      })
                    }
                    onError={failToast}
                  />
                )}
              </div>
            </div>
          )}
          {active?.conflict && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b px-2 py-1 text-[calc(11rem/14)]">
              <span>{t('This file changed on disk.')}</span>
              <button
                type="button"
                className="underline"
                disabled={workspaceMigrating}
                onClick={() => {
                  const targetRel = fromPreviewKey(active.rel);
                  if (
                    active.imageOnly ||
                    (isSvgRel(targetRel) &&
                      active.viewMode === 'preview' &&
                      active.textLoaded === false)
                  ) {
                    void readImageFile(targetRel).then((result) => {
                      if (!result) return;
                      if (result.ok) {
                        applyDiskImage(active.rel, result.dataUrl);
                      } else if (result.error === 'too-large') {
                        setOpenDocs((docs) =>
                          docs.map((doc) =>
                            doc.rel === active.rel
                              ? { ...doc, imageDataUrl: undefined, tooLarge: true, conflict: false }
                              : doc
                          )
                        );
                      }
                    });
                    return;
                  }
                  void readFile(targetRel).then((result) => {
                    if (!result?.ok) return;
                    setOpenDocs((docs) =>
                      docs.map((doc) =>
                        doc.rel === active.rel
                          ? {
                              ...doc,
                              contents: result.content,
                              draft: result.content,
                              version: doc.version + 1,
                              dirty: false,
                              conflict: false,
                              textLoaded: true,
                            }
                          : doc
                      )
                    );
                  });
                }}
              >
                {t('Reload')}
              </button>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            {!ready || !active ? (
              <div className="flex h-full items-center justify-center px-3 text-center text-sm text-muted-foreground">
                {ready ? t('Open a file from the tree.') : t('Loading...')}
              </div>
            ) : active.designPreview ? (
              designAvailable ? (
                <DesignFilePreview
                  key={active.rel}
                  conversationId={conversationId}
                  rel={active.rel}
                  revision={workspaceRevision}
                />
              ) : null
            ) : showingImagePreview && active.imageDataUrl ? (
              <FileImagePreview
                key={active.rel}
                src={active.imageDataUrl}
                alt={fromPreviewKey(active.rel)}
                onDimensions={setImageDimensions}
              />
            ) : active.tooLarge ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground">
                <span>{t('This file is too large to open in the editor.')}</span>
                {local && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => revealFile(active.rel)}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t(revealLabel())}
                  </Button>
                )}
              </div>
            ) : pluginViewer ? (
              <PluginFrame
                key={`${pluginViewer.pluginId}:${pluginViewer.id}:${pluginViewer.build ?? ''}:${active.rel}`}
                pluginId={pluginViewer.pluginId}
                entry={pluginViewer.entry}
                title={pluginViewer.title}
                sessionId={conversationId}
                file={{
                  rel: active.rel,
                  text: active.draft,
                  onEdit: (text) => {
                    if (workspaceMigrating) return;
                    setOpenDocs((docs) =>
                      docs.map((doc) =>
                        doc.rel === active.rel
                          ? { ...doc, draft: text, dirty: text !== doc.contents }
                          : doc
                      )
                    );
                  },
                }}
              />
            ) : active.preview || (active.viewMode === 'preview' && isMarkdownRel(active.rel)) ? (
              <div className="h-full overflow-auto px-3 py-2 text-sm">
                <FileMarkdownPreview
                  text={active.preview ? active.contents : active.draft}
                  baseDirRel={dirOf(fromPreviewKey(active.rel))}
                  resolveImage={resolvePreviewImage}
                  resolveRemoteImage={resolveRemotePreviewImage}
                />
              </div>
            ) : (
              <div ref={virtualizerContainerRef} className="h-full min-h-0">
                <Virtualizer style={VIRTUALIZER_STYLE}>
                  {activeFile && (
                    <File
                      key={`${active.rel}:${active.version}`}
                      file={activeFile}
                      edit={editReady}
                      editorOptions={editOptions}
                      options={fileOptions}
                    />
                  )}
                </Virtualizer>
              </div>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirmClose !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmClose(null);
        }}
        title={t('Unsaved changes')}
        description={
          confirmClose?.kind === 'one'
            ? t('This file has unsaved changes. Close anyway?')
            : t('Some files have unsaved changes. Close anyway?')
        }
        confirmLabel={t('Close')}
        onConfirm={() => {
          if (!confirmClose) return;
          if (confirmClose.kind === 'one' && confirmClose.rel) closeFile(confirmClose.rel);
          else if (confirmClose.kind === 'others' && confirmClose.rel) {
            const keep = confirmClose.rel;
            closeRels((path) => path !== keep);
          } else if (confirmClose.kind === 'right' && confirmClose.rel) {
            const keep = confirmClose.rel;
            const targets = new Set(
              idsToClose(
                openDocsRef.current.map((item) => item.rel),
                keep,
                'right'
              )
            );
            closeRels((path) => targets.has(path));
          } else closeRels(() => true);
          setConfirmClose(null);
        }}
      />
      <ConfirmDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDelete(null);
        }}
        title={t('Delete')}
        description={t('Delete {{name}} permanently?', { name: confirmDelete?.name ?? '' })}
        confirmLabel={t('Delete')}
        onConfirm={() => {
          if (!confirmDelete) return;
          const { rel } = confirmDelete;
          void window.electronAPI.workspaceFiles.remove({ ...req, rel }).then((result) => {
            if (!result.ok) {
              failToast(result.error);
              return;
            }
            recordMutation(rel);
            closeRels((path) => shouldCloseForDelete(path, rel));
            setExpandedDirs((set) => {
              let changed = false;
              const next = new Set<string>();
              for (const dirRel of set) {
                if (shouldCloseForDelete(dirRel, rel)) {
                  changed = true;
                  continue;
                }
                next.add(dirRel);
              }
              return changed ? next : set;
            });
            setConfirmDelete(null);
            bumpTree();
          });
        }}
      />
    </EditProvider>
  );
}

type TreeHandlers = {
  /** 当前激活 tab 的 rel（可能是预览 key），用于树行的选中态 */
  activeRel: string | null;
  draft: { parent: string; kind: 'file' | 'dir' } | null;
  renaming: { rel: string; name: string; at: 'tree' | 'tab' } | null;
  local: boolean;
  expandedDirs: Set<string>;
  onToggleDir: (rel: string) => void;
  onOpen: (rel: string) => void;
  onPreview: (rel: string) => void;
  onBrowser: (rel: string) => void;
  onDesignCanvas?: (rel: string) => void;
  onCopyPath: (rel: string) => void;
  onCopyRel: (rel: string) => void;
  onCopyFile: (rel: string) => void;
  onReveal: (rel: string) => void;
  onNewFile: (parent: string) => void;
  onNewFolder: (parent: string) => void;
  onRenameStart: (rel: string, name: string) => void;
  onDelete: (rel: string, name: string) => void;
  onDraftCancel: () => void;
  onRenameCancel: () => void;
  onDraftCommit: (parent: string, kind: 'file' | 'dir', name: string) => void;
  onRenameCommit: (rel: string, name: string) => void;
};

function NameDraft({
  depth,
  kind,
  initial,
  onCancel,
  onCommit,
  variant = 'tree',
}: {
  depth: number;
  kind: 'file' | 'dir';
  initial: string;
  onCancel: () => void;
  onCommit: (name: string) => void;
  variant?: 'tree' | 'tab';
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  const ignoreBlurRef = useRef(true);
  const finishedRef = useRef(false);
  useEffect(() => {
    const focusId = window.setTimeout(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    }, 0);
    const armId = window.setTimeout(() => {
      ignoreBlurRef.current = false;
    }, 50);
    return () => {
      window.clearTimeout(focusId);
      window.clearTimeout(armId);
    };
  }, []);
  const finish = (action: 'commit' | 'cancel') => {
    if (finishedRef.current) return;
    if (action === 'commit' && renameDraftDecision(value, initial) === 'commit') {
      finishedRef.current = true;
      onCommit(value.trim());
      return;
    }
    finishedRef.current = true;
    onCancel();
  };
  return (
    <input
      ref={inputRef}
      className={
        variant === 'tab'
          ? 'max-w-36 rounded-sm border bg-background px-1 py-0 text-[calc(11rem/14)] outline-none'
          : 'mx-1 my-0.5 w-[calc(100%-0.5rem)] rounded-sm border bg-background px-1 py-0.5 text-sm outline-none'
      }
      style={variant === 'tree' ? { marginLeft: 8 + depth * 12 } : undefined}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onBlur={() => {
        if (ignoreBlurRef.current) {
          inputRef.current?.focus();
          return;
        }
        finish('commit');
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          finish('cancel');
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          finish('commit');
        }
      }}
      aria-label={kind === 'dir' ? 'New Folder' : 'New File'}
    />
  );
}

function FileTree({
  rel,
  depth,
  conversationId,
  projectId,
  treeEpoch,
  ...handlers
}: {
  rel: string;
  depth: number;
  conversationId: string;
  projectId: string;
  treeEpoch: number;
} & TreeHandlers) {
  const [entries, setEntries] = useState<FilesDirEntry[] | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: treeEpoch 强制 listDir 刷新
  useEffect(() => {
    let alive = true;
    void window.electronAPI.workspaceFiles
      .listDir({ conversationId, projectId, rel: rel || undefined })
      .then((result) => {
        if (!alive) return;
        setEntries(result.ok ? result.entries : []);
      });
    return () => {
      alive = false;
    };
  }, [conversationId, projectId, rel, treeEpoch]);

  if (!entries) {
    return <div className="px-2 py-1 text-muted-foreground">…</div>;
  }

  const showDraft = handlers.draft?.parent === rel;

  return (
    <div>
      {entries.map((entry) => {
        const child = joinRel(rel, entry.name);
        const expanded = handlers.expandedDirs.has(child);
        if (entry.kind === 'dir') {
          const renameHere = handlers.renaming?.rel === child && handlers.renaming.at === 'tree';
          const row = renameHere ? (
            <NameDraft
              depth={depth}
              kind="dir"
              initial={entry.name}
              onCancel={handlers.onRenameCancel}
              onCommit={(name) => handlers.onRenameCommit(child, name)}
            />
          ) : (
            <button
              type="button"
              className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-muted/60"
              style={{ paddingLeft: 8 + depth * 12 }}
              onClick={() => handlers.onToggleDir(child)}
            >
              <ChevronRight className={cn('h-3.5 w-3.5 shrink-0', expanded && 'rotate-90')} />
              <FileTypeIcon name={child} isDir expanded={expanded} className="h-4 w-4" />
              <span className="truncate">{entry.name}</span>
            </button>
          );
          return (
            <div key={child}>
              <FileTreeMenu
                target={{ kind: 'dir', rel: child, name: entry.name }}
                local={handlers.local}
                onDesignCanvas={handlers.onDesignCanvas}
                onNewFile={handlers.onNewFile}
                onNewFolder={handlers.onNewFolder}
                onCopyPath={handlers.onCopyPath}
                onCopyRel={handlers.onCopyRel}
                onReveal={handlers.onReveal}
                onRename={handlers.onRenameStart}
                onDelete={handlers.onDelete}
              >
                {row}
              </FileTreeMenu>
              {expanded && (
                <FileTree
                  rel={child}
                  depth={depth + 1}
                  conversationId={conversationId}
                  projectId={projectId}
                  treeEpoch={treeEpoch}
                  {...handlers}
                />
              )}
            </div>
          );
        }
        return (
          <FileRow
            key={child}
            rel={child}
            name={entry.name}
            depth={depth}
            renaming={handlers.renaming?.rel === child && handlers.renaming.at === 'tree'}
            handlers={handlers}
          />
        );
      })}
      {showDraft && handlers.draft && (
        <NameDraft
          depth={depth}
          kind={handlers.draft.kind}
          initial=""
          onCancel={handlers.onDraftCancel}
          onCommit={(name) => handlers.onDraftCommit(rel, handlers.draft!.kind, name)}
        />
      )}
    </div>
  );
}

function FileRow({
  rel,
  name,
  depth,
  renaming,
  handlers,
}: {
  rel: string;
  name: string;
  depth: number;
  renaming: boolean;
  handlers: TreeHandlers;
}) {
  const active = handlers.activeRel != null && fromPreviewKey(handlers.activeRel) === rel;
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: `workspace-file:${rel}`,
    data: { type: 'workspace-file', relativePath: rel, name } satisfies DragPayload,
  });
  const row = renaming ? (
    <NameDraft
      depth={depth}
      kind="file"
      initial={name}
      onCancel={handlers.onRenameCancel}
      onCommit={(next) => handlers.onRenameCommit(rel, next)}
    />
  ) : (
    <button
      type="button"
      ref={setNodeRef}
      {...listeners}
      aria-current={active ? 'true' : undefined}
      style={{ paddingLeft: 20 + depth * 12, opacity: isDragging ? 0.4 : undefined }}
      className={cn(
        'flex w-full cursor-default items-center gap-1.5 px-2 py-1 text-left',
        active ? 'bg-selection font-medium text-selection-foreground' : 'hover:bg-accent/50'
      )}
      onClick={() => handlers.onOpen(rel)}
    >
      <FileTypeIcon name={rel} className="h-4 w-4" />
      <span className="truncate">{name}</span>
    </button>
  );
  return (
    <FileTreeMenu
      target={{ kind: 'file', rel, name }}
      local={handlers.local}
      onNewFile={handlers.onNewFile}
      onNewFolder={handlers.onNewFolder}
      onView={handlers.onOpen}
      onPreview={handlers.onPreview}
      onBrowser={handlers.onBrowser}
      onCopyPath={handlers.onCopyPath}
      onCopyRel={handlers.onCopyRel}
      onCopyFile={handlers.onCopyFile}
      onReveal={handlers.onReveal}
      onRename={handlers.onRenameStart}
      onDelete={handlers.onDelete}
      onSend={(path, label) => {
        insertComposerMention({
          kind: 'file',
          id: path,
          label,
          relativePath: path,
        });
      }}
    >
      {row}
    </FileTreeMenu>
  );
}
