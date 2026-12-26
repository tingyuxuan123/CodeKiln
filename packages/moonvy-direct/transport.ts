function receiver(connection: string) {
  const m = /^http:\/\/(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4})#(ck-[0-9a-f]{12})$/.exec(
    connection.trim()
  );
  if (!m || Number(m[2]) > 65535)
    throw new Error('请粘贴 CodeKiln 复制的完整连接信息（地址#配对码）');
  const parts = m[1].split('.').map(Number);
  const [a, b] = parts;
  if (
    parts.join('.') !== m[1] ||
    parts.some((n) => n > 255) ||
    !(
      m[1] === '127.0.0.1' ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    )
  ) {
    throw new Error('只支持本机或局域网 IPv4 地址');
  }
  return { url: `http://${m[1]}:${m[2]}`, token: m[3] };
}

export async function checkReceiver(connection: string) {
  const { url } = receiver(connection);
  const response = await fetch(`${url}/health`, { redirect: 'error', credentials: 'omit' });
  const info = await response.json().catch(() => null);
  if (!response.ok || !info?.ok || info.app !== 'codekiln-ps-receiver')
    throw new Error('不是 CodeKiln 接收端，请检查「从 PS 导入」窗口');
}

export async function sendHandoff(connection: string, bytes: Uint8Array) {
  await checkReceiver(connection);
  const { url, token } = receiver(connection);
  const response = await fetch(`${url}/api/ps-handoff`, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
    body:
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : (bytes.slice().buffer as ArrayBuffer),
  });
  if (response.status === 401) throw new Error('配对码已失效，请重新复制连接信息');
  const result = await response.json().catch(() => null);
  if (
    !response.ok ||
    !result?.ok ||
    typeof result.packageId !== 'string' ||
    !Number.isInteger(result.boardCount)
  ) {
    throw new Error(
      `接收失败（HTTP ${response.status}）：${result?.error || '请重新打开「从 PS 导入」后重试'}`
    );
  }
  return { packageId: result.packageId as string, boardCount: result.boardCount as number };
}
