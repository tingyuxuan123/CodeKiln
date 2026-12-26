import { parseConnectionString } from './core/classifier';
import { formatErrorMessage } from './core/uxpHelpers';
import {
  exportSelectedArtboards,
  type ScannedArtboard,
  savePsvetWithDialog,
  scanActiveDocument,
} from './ps/bridge';

const PLUGIN_VERSION = '0.1.4';
const STORAGE_URL_KEY = 'codekiln_ps_receiver_url';
const STORAGE_TOKEN_KEY = 'codekiln_ps_receiver_token';

const elDocName = document.getElementById('doc-name') as HTMLElement;
const elBoardCount = document.getElementById('board-count') as HTMLElement;
const elBoardList = document.getElementById('board-list') as HTMLElement;
const elBtnRefresh = document.getElementById('btn-refresh') as HTMLButtonElement;
const elBtnToggleAll = document.getElementById('btn-toggle-all') as HTMLButtonElement;
const elInputConn = document.getElementById('input-conn') as HTMLInputElement;
const elInputToken = document.getElementById('input-token') as HTMLInputElement;
const elBtnTest = document.getElementById('btn-test') as HTMLButtonElement;
const elConnBadge = document.getElementById('conn-badge') as HTMLElement;
const elStatusText = document.getElementById('status-text') as HTMLElement;
const elProgressBar = document.getElementById('progress-bar') as HTMLElement;
const elBtnPush = document.getElementById('btn-push') as HTMLButtonElement;
const elBtnSave = document.getElementById('btn-save') as HTMLButtonElement;

let scannedBoards: ScannedArtboard[] = [];
let selectedIds = new Set<number>();
let busy = false;

function setStatus(message: string, isError = false, progress?: number) {
  elStatusText.textContent = message;
  elStatusText.classList.toggle('err', isError);
  if (typeof progress === 'number') {
    elProgressBar.style.width = `${Math.max(0, Math.min(100, progress))}%`;
  }
}

function setBusy(next: boolean) {
  busy = next;
  for (const el of [elBtnRefresh, elBtnToggleAll, elBtnTest, elBtnPush, elBtnSave]) {
    el.disabled = next;
    if (next) el.setAttribute('disabled', '');
    else el.removeAttribute('disabled');
  }
}

function getScale(): 1 | 2 | 3 {
  const checked = document.querySelector<HTMLInputElement>('input[name="scale"]:checked');
  const val = Number(checked?.value);
  return val === 1 || val === 2 || val === 3 ? val : 2;
}

function setScaleRadio(scale: 1 | 2 | 3) {
  const radio = document.querySelector<HTMLInputElement>(`input[name="scale"][value="${scale}"]`);
  if (radio) radio.checked = true;
}

function inferScaleFromBoards(boards: readonly ScannedArtboard[]): 1 | 2 | 3 {
  if (!boards.length) return 2;
  const widths = boards.map((b) => b.width).sort((a, b) => a - b);
  const medianW = widths[Math.floor(widths.length / 2)];
  const portrait = boards.filter((b) => b.height >= b.width).length >= boards.length / 2;
  if (portrait && medianW >= 640 && medianW <= 860) return 2;
  if (portrait && medianW >= 1080 && medianW <= 1290) return 3;
  return 1;
}

function renderBoards() {
  elBoardList.innerHTML = '';
  elBoardCount.textContent = `${selectedIds.size} / ${scannedBoards.length} 张`;
  elBtnToggleAll.textContent =
    scannedBoards.length > 0 && selectedIds.size === scannedBoards.length ? '取消全选' : '全选';

  if (!scannedBoards.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = '请先在 Photoshop 中打开设计稿，然后点击「刷新画板」。';
    elBoardList.appendChild(empty);
    return;
  }

  for (const board of scannedBoards) {
    const row = document.createElement('label');
    row.className = 'board-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedIds.has(board.id);
    cb.addEventListener('change', () => {
      if (cb.checked) selectedIds.add(board.id);
      else selectedIds.delete(board.id);
      elBoardCount.textContent = `${selectedIds.size} / ${scannedBoards.length} 张`;
      elBtnToggleAll.textContent = selectedIds.size === scannedBoards.length ? '取消全选' : '全选';
    });

    const title = document.createElement('span');
    title.className = 'board-title';
    title.textContent = board.title;
    title.title = board.title;

    const size = document.createElement('span');
    size.className = 'board-size';
    size.textContent = `${board.width}×${board.height}`;

    row.appendChild(cb);
    row.appendChild(title);
    row.appendChild(size);
    elBoardList.appendChild(row);
  }
}

async function refreshBoards() {
  if (busy) return;
  try {
    setStatus('正在扫描当前 PSD 画板…', false, 0);
    const result = await scanActiveDocument();
    elDocName.textContent = `${result.documentName} (${result.artboards.length} 张画板)`;
    scannedBoards = result.artboards;
    selectedIds = new Set(
      result.artboards.length <= 6
        ? result.artboards.map((b) => b.id)
        : result.artboards.slice(0, 4).map((b) => b.id)
    );
    setScaleRadio(inferScaleFromBoards(result.artboards));
    renderBoards();
    setStatus('就绪', false, 0);
  } catch (error) {
    scannedBoards = [];
    selectedIds.clear();
    elDocName.textContent = '未检测到打开的 PSD 文档';
    renderBoards();
    setStatus(formatErrorMessage(error, '读取文档失败'), true, 0);
  }
}

function normalizeEndpoint(): { url: string; token: string } {
  const parsed = parseConnectionString(elInputConn.value);
  const token = (parsed.token || elInputToken.value).trim();
  if (parsed.token) {
    elInputConn.value = parsed.url;
    elInputToken.value = parsed.token;
  }
  const url = parsed.url.replace(/\/+$/, '');
  try {
    localStorage.setItem(STORAGE_URL_KEY, url);
    localStorage.setItem(STORAGE_TOKEN_KEY, token);
  } catch {
    // Ignore storage unavailability
  }
  return { url, token };
}

async function testConnection() {
  const { url } = normalizeEndpoint();
  if (!url) {
    elConnBadge.textContent = '未填写地址';
    elConnBadge.className = 'badge err';
    return;
  }
  elConnBadge.textContent = '检测中…';
  elConnBadge.className = 'badge';
  try {
    const response = await fetch(`${url}/health`);
    const json = (await response.json()) as { ok?: boolean; app?: string };
    if (response.ok && json.ok && json.app === 'codekiln-ps-receiver') {
      elConnBadge.textContent = '已连接';
      elConnBadge.className = 'badge ok';
      setStatus('已连接到 CodeKiln 接收服务', false);
    } else {
      elConnBadge.textContent = '端口不匹配';
      elConnBadge.className = 'badge err';
      setStatus('目标地址不是 CodeKiln PS 接收服务', true);
    }
  } catch (error) {
    elConnBadge.textContent = '连接失败';
    elConnBadge.className = 'badge err';
    const detail = formatErrorMessage(error, '');
    setStatus(
      detail
        ? `无法连接 CodeKiln（${detail}）：请保持 CodeKiln「从 PS 导入」弹窗打开`
        : '无法连接 CodeKiln：请先在 CodeKiln 设计画廊打开「从 PS 导入」',
      true
    );
  }
}

async function handlePush() {
  if (busy) return;
  if (!selectedIds.size) {
    setStatus('请先勾选至少 1 张画板', true);
    return;
  }
  const { url, token } = normalizeEndpoint();
  if (!url || !token) {
    setStatus('请先从 CodeKiln 复制并粘贴连接信息（地址#配对码）', true);
    return;
  }
  setBusy(true);
  let phase = '导出画板';
  try {
    const exported = await exportSelectedArtboards({
      selectedIds: [...selectedIds],
      scale: getScale(),
      pluginVersion: PLUGIN_VERSION,
      onProgress: (pct, msg) => setStatus(msg, false, pct),
    });

    phase = '推送到 CodeKiln';
    setStatus('正在推送到 CodeKiln…', false, 97);
    const body = exported.bytes.buffer.slice(
      exported.bytes.byteOffset,
      exported.bytes.byteOffset + exported.bytes.byteLength
    ) as ArrayBuffer;
    const response = await fetch(`${url}/api/ps-handoff`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body,
    });
    const payload = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      boardCount?: number;
    };
    if (!response.ok || !payload.ok) {
      throw new Error(
        response.status === 401
          ? '配对码不正确，请从 CodeKiln 重新复制'
          : payload.error || `推送失败 (HTTP ${response.status})`
      );
    }
    elConnBadge.textContent = '已推送';
    elConnBadge.className = 'badge ok';
    setStatus(
      `已推送 ${exported.boardCount} 张画板到 CodeKiln，请在 CodeKiln 中确认导入`,
      false,
      100
    );
  } catch (error) {
    const detail = formatErrorMessage(error, '未知错误');
    setStatus(`${phase}失败：${detail}`, true);
  } finally {
    setBusy(false);
  }
}

async function handleSaveFile() {
  if (busy) return;
  if (!selectedIds.size) {
    setStatus('请先勾选至少 1 张画板', true);
    return;
  }
  setBusy(true);
  try {
    const exported = await exportSelectedArtboards({
      selectedIds: [...selectedIds],
      scale: getScale(),
      pluginVersion: PLUGIN_VERSION,
      onProgress: (pct, msg) => setStatus(msg, false, pct),
    });
    const saved = await savePsvetWithDialog(exported.name, exported.bytes);
    if (saved) {
      setStatus(
        `已保存 .psvet（${exported.boardCount} 张画板），直接拖入 CodeKiln 即可`,
        false,
        100
      );
    } else {
      setStatus('已取消保存', false, 0);
    }
  } catch (error) {
    setStatus(`导出失败：${formatErrorMessage(error, '未知错误')}`, true);
  } finally {
    setBusy(false);
  }
}

// Restore last saved connection settings
try {
  const savedUrl = localStorage.getItem(STORAGE_URL_KEY);
  const savedToken = localStorage.getItem(STORAGE_TOKEN_KEY);
  if (savedUrl) elInputConn.value = savedUrl;
  if (savedToken) elInputToken.value = savedToken;
} catch {
  // Ignore
}

elInputConn.addEventListener('change', () => normalizeEndpoint());
elInputConn.addEventListener('blur', () => normalizeEndpoint());
elBtnRefresh.addEventListener('click', () => void refreshBoards());
elBtnToggleAll.addEventListener('click', () => {
  if (selectedIds.size === scannedBoards.length) selectedIds.clear();
  else selectedIds = new Set(scannedBoards.map((b) => b.id));
  renderBoards();
});
elBtnTest.addEventListener('click', () => void testConnection());
elBtnPush.addEventListener('click', () => void handlePush());
elBtnSave.addEventListener('click', () => void handleSaveFile());

// Register panel lifecycle AFTER DOM refs & handlers are initialized (avoids TDZ in UXP)
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { entrypoints } = require('uxp') as {
    entrypoints?: { setup(config: Record<string, unknown>): void };
  };
  entrypoints?.setup({
    panels: {
      'codekiln-vetta-panel': {
        show() {
          setTimeout(() => void refreshBoards(), 0);
        },
      },
    },
  });
} catch {
  // Ignore when loaded outside UXP host
}

void refreshBoards();
