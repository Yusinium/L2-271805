// ai-bridge.js — Cầu nối chạy Institute độc lập với Gemini API (tự động chọn model & dự phòng)
(function () {
  if (window.claude && window.claude.use) return;

  const KEY_STORAGE = 'gbcfa:gemini_key';
  let CACHED_MODELS = null;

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

  async function pickModels(key, tier) {
    if (!CACHED_MODELS) {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': key }
      });
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        alert(`Không lấy được danh sách model (${r.status}):\n${t}`);
        if (r.status === 400 || r.status === 401 || r.status === 403) {
          localStorage.removeItem(KEY_STORAGE);
        }
        throw new Error('ListModels failed');
      }
      const data = await r.json();
      CACHED_MODELS = (data.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => m.name.replace(/^models\//, ''))
        .filter(n => !/embedding|tts|image|audio|robotics|computer-use|aqa/i.test(n));
    }

    const rank = (name) => {
      let s = 0;
      const v = name.match(/gemini-(\d+(?:\.\d+)?)/i);
      if (v) s += parseFloat(v[1]) * 100;
      if (tier === 'complex') {
        if (/pro/i.test(name)) s += 50;
        else if (/flash/i.test(name) && !/lite/i.test(name)) s += 30;
      } else {
        if (/flash/i.test(name) && !/lite/i.test(name)) s += 50;
        else if (/pro/i.test(name)) s += 40;
      }
      if (/lite/i.test(name)) s -= 15;
      if (/exp|preview/i.test(name)) s -= 5;
      return s;
    };

    const sorted = [...CACHED_MODELS].sort((a, b) => rank(b) - rank(a));
    return sorted.length ? sorted.slice(0, 4) : ['gemini-3.5-flash-lite'];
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
    const models = await pickModels(key, opts.modelTier);
    const body = { contents };
    if (isJson) {
      body.generationConfig = { responseMimeType: 'application/json' };
    }

    let lastErr = null;
    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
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
        alert('Lỗi kết nối mạng:\n' + (netErr?.message || netErr));
        throw netErr;
      }

      if (resp.ok) {
        const data = await resp.json();
        const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
        if (opts.onText) opts.onText({ text });
        return text;
      }

      const errTxt = await resp.text().catch(() => '');
      lastErr = { status: resp.status, model, errTxt };

      if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
        localStorage.removeItem(KEY_STORAGE);
        alert(`Lỗi xác thực API Key (${resp.status}):\n${errTxt}`);
        throw new Error(`Gemini API lỗi ${resp.status}`);
      }
      if (resp.status === 503 || resp.status === 429) {
        continue; // Quá tải hoặc giới hạn tạm thời -> tự động chuyển sang model kế tiếp
      }

      alert(`Lỗi từ Google khi gọi ${model} (${resp.status}):\n${errTxt}`);
      throw new Error(`Gemini API lỗi ${resp.status}`);
    }

    alert(`Tất cả model đều đang quá tải (${lastErr?.status || 'lỗi mạng'}). Bạn thử lại sau 1 phút nhé.`);
    throw { code: 'rate_limited' };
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
