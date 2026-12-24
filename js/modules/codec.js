// =========================================================================
// 模块 6 实现：编解码全家桶 (CodecModule) —— Base64 / URL / Unicode
// =========================================================================
const CodecModule = {
  tab: 'base64',
  b64UrlSafe: false,
  urlWhole: false,
  urlPlus: true,
  uniUpper: false,
  imageInfo: null,

  TABS: {
    base64: { encode: '编码 →', decode: '← 解码', hint: '支持中文；粘贴 Data URL 或图片 Base64 后点「解码」可预览', placeholder: '输入要编码的文本，或粘贴 Base64 / Data URL…' },
    url: { encode: 'Encode →', decode: '← Decode', hint: '默认按「参数值」编码（encodeURIComponent）', placeholder: '输入要编码的文本，或粘贴 %E4%B8%AD 形式的已编码内容…' },
    unicode: { encode: '中文 → \\uXXXX', decode: '\\uXXXX → 中文', hint: '仅转义非 ASCII 字符（中文、全角符号、Emoji）', placeholder: '输入中文，或粘贴 \\u4e2d\\u6587 形式的转义文本…' }
  },

  init() {
    this.setTab('base64');
  },

  setTab(tab) {
    this.tab = tab;
    const active = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 text-violet-600 dark:text-violet-400 shadow-2xs border border-slate-200/70 dark:border-slate-700 cursor-pointer transition-all';
    const idle = 'px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer transition-all';
    Object.keys(this.TABS).forEach(t => {
      document.getElementById(`codec-tab-${t}`).className = t === tab ? active : idle;
    });
    const cfg = this.TABS[tab];
    document.getElementById('codec-encode-btn').textContent = cfg.encode;
    document.getElementById('codec-decode-btn').textContent = cfg.decode;
    document.getElementById('codec-input').placeholder = cfg.placeholder;
    document.getElementById('codec-input-hint').textContent = cfg.hint;
    document.getElementById('codec-image-panel').classList.toggle('hidden', tab !== 'base64');
    this.renderOptions();
    this.updateCounts();
  },

  renderOptions() {
    const chk = (id, checked, label) => `<label class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111622] border border-slate-200/90 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 cursor-pointer hover:border-violet-400/60 transition-colors"><input id="${id}" type="checkbox" ${checked ? 'checked' : ''} onchange="CodecModule.onOption(this)" class="rounded accent-violet-500 cursor-pointer" />${label}</label>`;
    const el = document.getElementById('codec-options');
    if (this.tab === 'base64') {
      el.innerHTML = chk('codec-opt-urlsafe', this.b64UrlSafe, 'URL-safe 输出（用 - _ 且去掉 = 填充）');
    } else if (this.tab === 'url') {
      el.innerHTML = chk('codec-opt-whole', this.urlWhole, '整段 URL 模式（保留 :// ? & =）') + chk('codec-opt-plus', this.urlPlus, '解码时把 + 当作空格');
    } else {
      el.innerHTML = chk('codec-opt-upper', this.uniUpper, '十六进制大写（\\u4E2D）');
    }
  },

  onOption(input) {
    const map = { 'codec-opt-urlsafe': 'b64UrlSafe', 'codec-opt-whole': 'urlWhole', 'codec-opt-plus': 'urlPlus', 'codec-opt-upper': 'uniUpper' };
    if (map[input.id]) this[map[input.id]] = input.checked;
  },

  // ---------- 编解码实现 ----------
  b64Encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    const out = btoa(bin);
    return this.b64UrlSafe ? out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : out;
  },

  b64Decode(str) {
    let s = str.trim().replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '');
    if (s.length % 4 === 1 || !/^[A-Za-z0-9+/\-_]+={0,2}$/.test(s)) throw new Error('不是合法的 Base64 字符串');
    s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    while (s.length % 4) s += '=';
    let bin;
    try { bin = atob(s); } catch (_) { throw new Error('不是合法的 Base64 字符串'); }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { text: new TextDecoder().decode(bytes), bytes };
  },

  toDataUrl(bytes, mime) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return `data:${mime};base64,${btoa(bin)}`;
  },

  // 通过文件头魔数识别常见图片格式
  sniffImage(b) {
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return 'image/x-icon';
    return null;
  },

  urlEncode(str) {
    try { return this.urlWhole ? encodeURI(str) : encodeURIComponent(str); }
    catch (_) { throw new Error('包含无法编码的孤立 Unicode 字符'); }
  },

  urlDecode(str) {
    try {
      let s = str;
      if (!this.urlWhole && this.urlPlus) s = s.replace(/\+/g, ' ');
      return this.urlWhole ? decodeURI(s) : decodeURIComponent(s);
    } catch (_) { throw new Error('不是合法的 URL 编码（% 后面不是有效的十六进制）'); }
  },

  unicodeEncode(str) {
    const hex = n => {
      const h = n.toString(16).padStart(4, '0');
      return '\\u' + (this.uniUpper ? h.toUpperCase() : h);
    };
    let out = '';
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      if (cp <= 0x7e) {
        out += ch;
      } else if (cp > 0xffff) {
        const t = cp - 0x10000;
        out += hex(0xd800 + (t >> 10)) + hex(0xdc00 + (t & 0x3ff));
      } else {
        out += hex(cp);
      }
    }
    return out;
  },

  // 最多解 3 轮，兼容日志里常见的双反斜杠形式（\\u4e2d）：先把双反斜杠收敛成单个再解码
  unicodeDecode(str) {
    let s = str;
    for (let i = 0; i < 3 && /\\u[0-9a-fA-F]{4}/.test(s); i++) {
      s = s.replace(/\\\\u/g, '\\u').replace(/\\u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
    }
    return s;
  },

  run(direction) {
    const input = document.getElementById('codec-input').value;
    const output = document.getElementById('codec-output');
    const extra = document.getElementById('codec-output-extra');
    extra.textContent = '';
    if (!input.trim()) {
      showToast('请先在左侧输入内容', 'warning');
      return;
    }
    try {
      let result = '';
      if (this.tab === 'base64') {
        if (direction === 'encode') {
          result = this.b64Encode(input);
          extra.textContent = `UTF-8 · ${new TextEncoder().encode(input).length} 字节`;
        } else {
          const dec = this.b64Decode(input);
          const mime = this.sniffImage(dec.bytes) || (/^\s*<svg[\s>]/i.test(dec.text) ? 'image/svg+xml' : null);
          if (mime) {
            this.showImage(this.toDataUrl(dec.bytes, mime), dec.bytes.length, mime);
            result = `（${mime} 图片二进制数据，共 ${dec.bytes.length} 字节 · 预览见下方）`;
          } else {
            this.clearImage();
            result = dec.text;
          }
          extra.textContent = `${dec.bytes.length} 字节`;
        }
      } else if (this.tab === 'url') {
        result = direction === 'encode' ? this.urlEncode(input) : this.urlDecode(input);
      } else {
        result = direction === 'encode' ? this.unicodeEncode(input) : this.unicodeDecode(input);
      }
      output.value = result;
    } catch (err) {
      output.value = '';
      showToast('转换失败：' + (err && err.message ? err.message : '内容格式不正确'), 'error');
    }
    this.updateCounts();
  },

  swap() {
    const out = document.getElementById('codec-output').value;
    if (!out.trim()) {
      showToast('右侧还没有结果', 'warning');
      return;
    }
    document.getElementById('codec-input').value = out;
    document.getElementById('codec-output').value = '';
    this.updateCounts();
  },

  clear() {
    document.getElementById('codec-input').value = '';
    document.getElementById('codec-output').value = '';
    document.getElementById('codec-output-extra').textContent = '';
    this.clearImage();
    this.updateCounts();
  },

  updateCounts() {
    document.getElementById('codec-input-count').textContent = `${document.getElementById('codec-input').value.length} 字符`;
    document.getElementById('codec-output-count').textContent = `${document.getElementById('codec-output').value.length} 字符`;
  },

  copyOutput() {
    const out = document.getElementById('codec-output').value;
    if (!out.trim()) {
      showToast('右侧还没有可复制的结果', 'warning');
      return;
    }
    // 图片二进制时，复制的是下方的 Data URL
    if (out.startsWith('（') && this.imageInfo) {
      copyTextSafe(this.imageInfo.dataUrl, '已复制图片 Data URL');
      return;
    }
    copyTextSafe(out, '已复制转换结果');
  },

  // ---------- 图片 ⇄ Base64 ----------
  showImage(dataUrl, byteLen, mime) {
    const img = document.getElementById('codec-image-el');
    img.onload = () => { document.getElementById('codec-image-dims').textContent = `${img.naturalWidth} × ${img.naturalHeight}`; };
    img.src = dataUrl;
    document.getElementById('codec-image-empty').classList.add('hidden');
    document.getElementById('codec-image-preview').classList.remove('hidden');
    document.getElementById('codec-image-size').textContent = byteLen > 1024 ? `${(byteLen / 1024).toFixed(1)} KB` : `${byteLen} B`;
    document.getElementById('codec-image-mime').textContent = mime;
    this.imageInfo = { dataUrl, mime };
  },

  clearImage() {
    const img = document.getElementById('codec-image-el');
    if (!img) return;
    img.removeAttribute('src');
    this.imageInfo = null;
    document.getElementById('codec-image-empty').classList.remove('hidden');
    document.getElementById('codec-image-preview').classList.add('hidden');
  },

  copyImage() {
    if (!this.imageInfo) {
      showToast('没有可复制的图片', 'warning');
      return;
    }
    copyTextSafe(this.imageInfo.dataUrl, '已复制图片 Data URL');
  },

  loadImageFile(file) {
    if (!file.type.startsWith('image/')) {
      showToast('请选择图片文件', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      document.getElementById('codec-output').value = reader.result;
      this.showImage(reader.result, file.size, file.type);
      this.updateCounts();
      showToast(`已生成 Data URL（${file.name}），点「复制结果」即可使用`, 'success');
    };
    reader.readAsDataURL(file);
  },

  handleImageFile(e) {
    const file = e.target.files[0];
    if (file) this.loadImageFile(file);
    e.target.value = '';
  },

  handleImageDrop(e) {
    e.preventDefault();
    e.currentTarget.classList.remove('ring-2', 'ring-fuchsia-500/50');
    const file = e.dataTransfer.files[0];
    if (file) this.loadImageFile(file);
  }
};
