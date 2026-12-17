// ai-bridge.js — Cầu nối chạy Institute độc lập với Gemini API (BYOK)
(function () {
  if (window.claude && window.claude.use) return;

  const KEY_STORAGE = 'gbcfa:gemini_key';

  function getApiKey() {
    let key = localStorage.getItem(KEY_STORAGE);
    if (!key) {
      key = prompt('Nhập Gemini API Key của bạn (lấy tại aistudio.google.com).\nKey chỉ lưu trên trình duyệt này:');
      if (key && key.trim()) {
        key = key.trim();
        localStorage.setItem(KEY_STORAGE, key);
      } else {
        throw { code: 'not_granted' };
      }
    }
    return key;
  }

  async function blobToBase64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result.split(',')[1]);
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  }

  async function callGemini(contents, opts = {}, isJson = false) {
    const key = getApiKey();
    const model = opts.modelTier === 'complex' ? 'gemini-3.5-pro' : 'gemini-3.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const body = { contents };
    if (isJson) {
      body.generationConfig = { responseMimeType: 'application/json' };
    }

    let resp;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key
        },
        body: JSON.stringify(body),
        signal: opts.signal
      });
    } catch (netErr) {
      if (netErr && netErr.name === 'AbortError') throw { code: 'cancelled' };
      alert('Lỗi kết nối mạng / CORS:\n' + (netErr?.message || netErr));
      throw netErr;
    }

    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      alert(`Lỗi từ Google (${resp.status}):\n${errTxt}`);
      if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
        localStorage.removeItem(KEY_STORAGE);
      }
      if (resp.status === 429) throw { code: 'rate_limited' };
      throw new Error(`Gemini API lỗi ${resp.status}`);
    }

    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (opts.onText) opts.onText({ text });
    return text;
  }

  const sample = async function (messages, opts = {}) {
    const contents = messages.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content || '') }]
    }));
    const text = await callGemini(contents, opts, false);
    return { text };
  };

  sample.json = async function (promptText, opts = {}) {
    const parts = [{ text: String(promptText || '') }];
    if (opts.images && opts.images.length) {
      for (const img of opts.images) {
        const b64 = await blobToBase64(img);
        parts.push({ inlineData: { mimeType: img.type || 'image/jpeg', data: b64 } });
      }
    }
    const raw = await callGemini([{ role: 'user', parts }], opts, true);
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      throw { code: 'invalid_json' };
    }
  };

  sample.limits = async () => ({ images: { maxCount: 4 } });

  const downloads = {
    save: async ({ filename, data }) => {
      const blob = new Blob([data], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  };

  window.claude = {
    use: async (cap) => {
      if (cap === 'sample') return sample;
      if (cap === 'downloads') return downloads;
      return null;
    }
  };
})();
