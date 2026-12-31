/* DeepSeek đọc ảnh dự phòng cho Claude. Nhận và trả theo dạng của Anthropic SDK để dùng chung createReader.
   DeepSeek chỉ bảo đảm ra JSON chứ không ép đúng khuôn, nên khuôn được viết thêm vào lời dặn và kiểm lại ở đây. */
const fits = t => { try { const l = JSON.parse(t).transactions; return Array.isArray(l) && l.every(x => x && typeof x === 'object' && !Array.isArray(x) && Object.entries(x).every(([k, v]) => v === null || typeof v === (k === 'amount' ? 'number' : 'string'))); } catch { return false; } };

export const createDeepseek = (key, { thinking = false, http = (...a) => fetch(...a) } = {}) => ({ beta: { messages: { create: async q => {
  const [img, text] = q.messages[0].content;
  const r = await http('https://api.deepseek.com/chat/completions', { method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: q.model, max_tokens: q.max_tokens, response_format: { type: 'json_object' }, thinking: { type: thinking ? 'enabled' : 'disabled' }, ...(thinking && { reasoning_effort: 'low' }), messages: [
      { role: 'system', content: `${q.system}\n\nChỉ trả về một đối tượng JSON đúng theo JSON Schema này, đủ mọi trường:\n${JSON.stringify(q.output_config.format.schema)}` },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:${img.source.media_type};base64,${img.source.data}` } }, text] }] }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error('DeepSeek: ' + (b.error?.message ?? 'lỗi máy chủ')), { status: r.status });
  const c = b.choices?.[0], out = c?.message?.content;
  return { stop_reason: c?.finish_reason !== 'stop' ? c?.finish_reason ?? 'error' : fits(out) ? 'end_turn' : 'schema_enforcement_failed', content: [{ type: 'text', text: out }], usage: { input_tokens: b.usage?.prompt_tokens, output_tokens: b.usage?.completion_tokens } };
} } } });
