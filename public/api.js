let onExpired = () => {};
export const whenExpired = fn => onExpired = fn;

export async function call(method, url, body) {
  let res;
  try {
    res = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': body instanceof Blob ? body.type : 'application/json' } : {}, body: body instanceof Blob ? body : body && JSON.stringify(body) });
  } catch { throw Object.assign(new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'), { code: 'unavailable' }); }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const code = { 400: 'invalid_argument', 404: 'invalid_argument', 401: 'revoked' }[res.status] ?? 'unavailable';
  throw Object.assign(new Error(data.error || 'Máy chủ gặp lỗi. Hãy thử lại.'), { code, status: res.status });
}

// Khoản, ví và giao dịch: tải khi mở, khi quay lại tab và mỗi phút, để thấy thay đổi từ thiết bị khác
export function openData(next, fail) {
  let writes = 0, loading = false, missed = false;
  async function refresh() {
    if (loading) return void (missed = true);
    loading = true;
    let again = false;
    try {
      const at = writes, list = await call('GET', '/all');
      if (at === writes) next(list); else again = true; // vừa có ghi xen vào, bản tải này đã cũ
    } catch (e) { e.code === 'revoked' ? onExpired() : fail(e); }
    loading = false;
    if (again || missed) { missed = false; setTimeout(refresh, 700); }
  }
  const write = async (...a) => {
    writes++;
    try { return await call(...a); }
    catch (e) { if (e.code === 'revoked') onExpired(); throw e; }
    finally { writes++; }
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
  refresh();
  return {
    refresh,
    post: (url, body) => write('POST', url, body),
    doc: (table, id) => { const u = `/${table}/${id}`; return { set: d => write('PUT', u, d), update: d => write('PATCH', u, d), delete: () => write('DELETE', u) }; }
  };
}
