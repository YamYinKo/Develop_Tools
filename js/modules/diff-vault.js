// =========================================================================
// 模块 4 实现：Diff 文本 / JSON 对比器 (DiffModule)
// =========================================================================
const isPlainObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const DIFF_MARK_A = 'bg-red-100 text-red-700 dark:bg-red-500/25 dark:text-red-300 rounded-sm';
const DIFF_MARK_B = 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/25 dark:text-emerald-300 rounded-sm';

// =========================================================================
// Diff 文件版本库持久化层：优先使用 IndexedDB（大容量），不可用时自动降级 localStorage
// =========================================================================
const DiffVaultStore = {
  DB_NAME: 'DevStudioDiffVaultDB',
  STORE_NAME: 'vault',
  RECORD_KEY: 'files_v1',
  LS_KEY: 'devstudio_diff_vault_v1',
  SYNC_KEY: 'devstudio_diff_vault_sync_v1',
  dbPromise: null,
  idbDisabled: false,
  engine: 'IndexedDB',

  openDb() {
    if (this.idbDisabled) return Promise.reject(new Error('IndexedDB disabled'));
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        this.idbDisabled = true;
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      try {
        const req = indexedDB.open(this.DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.STORE_NAME)) {
            db.createObjectStore(this.STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.idbDisabled = true;
          reject(req.error || new Error('IndexedDB open failed'));
        };
      } catch (err) {
        this.idbDisabled = true;
        reject(err);
      }
    });
    return this.dbPromise;
  },

  readLocalStorage() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.LS_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (_) {
      return [];
    }
  },

  writeLocalStorage(files) {
    localStorage.setItem(this.LS_KEY, JSON.stringify(files));
  },

  async load() {
    try {
      const db = await this.openDb();
      const idbFiles = await new Promise((resolve, reject) => {
        const tx = db.transaction(this.STORE_NAME, 'readonly');
        const req = tx.objectStore(this.STORE_NAME).get(this.RECORD_KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      this.engine = 'IndexedDB';
      if (Array.isArray(idbFiles)) return idbFiles;
      // 首次使用 IndexedDB 时，若之前有降级存到 localStorage 的数据则自动迁移进来
      const lsFiles = this.readLocalStorage();
      if (lsFiles.length) {
        await this.save(lsFiles);
        return lsFiles;
      }
      return [];
    } catch (_) {
      this.engine = 'localStorage';
      return this.readLocalStorage();
    }
  },

  async save(files) {
    try {
      const db = await this.openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(this.STORE_NAME, 'readwrite');
        tx.objectStore(this.STORE_NAME).put(files, this.RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      });
      this.engine = 'IndexedDB';
      this.notifyOtherTabs();
      return { ok: true, engine: this.engine };
    } catch (_) {
      this.idbDisabled = true;
      this.engine = 'localStorage';
      try {
        this.writeLocalStorage(files);
        this.notifyOtherTabs();
        return { ok: true, engine: this.engine };
      } catch (err) {
        return { ok: false, error: err };
      }
    }
  },

  notifyOtherTabs() {
    try {
      localStorage.setItem(this.SYNC_KEY, `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    } catch (_) {}
  }
};

const DiffModule = {
  ignoreArrayOrder: false,
  onlyDiff: false,
  rows: [],
  MAX_RENDER: 3000,

  // 文件版本库状态
  vault: [],                  // [{ id, name, createdAt, updatedAt, nextSeq, versions: [{ id, seq, label, note, content, createdAt, sizeBytes, lines }] }]
  vaultLoaded: false,
  activeFileId: '__all__',    // 当前顶部选中的文件 id（'__all__' 表示全部文件 / 跨文件对比）
  expandedFileIds: new Set(), // 右侧版本库面板中展开的文件 id 集合
  vaultSearch: '',
  userTouchedEditor: false,

  // 左右两侧当前载入的版本元信息：{ fileId, versionId, fileName, versionLabel, content, dirty }
  sideMeta: { a: null, b: null },
  // 导入/拖拽本地文件时记住文件名，便于「保存版本」自动填入
  lastImportedName: { a: '', b: '' },

  // 保存弹窗与编辑弹窗临时状态
  saveModalState: { source: 'b', mode: 'existing' },
  editVerState: null,

  async init() {
    // 监听键盘 Escape 关闭弹窗
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!document.getElementById('diff-save-modal').classList.contains('hidden')) this.closeSaveModal();
      if (!document.getElementById('diff-edit-ver-modal').classList.contains('hidden')) this.closeEditVerModal();
    });
    // 多标签页同步：其它标签页修改版本库时自动重新载入
    window.addEventListener('storage', (e) => {
      if (e.key === DiffVaultStore.SYNC_KEY || e.key === DiffVaultStore.LS_KEY) {
        this.reloadVaultFromDisk(false);
      }
    });

    await this.reloadVaultFromDisk(true);
  },

  async onShow() {
    if (!this.vaultLoaded) return;
    await this.reloadVaultFromDisk(false);
  },

  async reloadVaultFromDisk(isInitialLoad = false) {
    const raw = await DiffVaultStore.load();
    this.vault = this.normalizeVault(raw);
    this.vaultLoaded = true;

    // 维护当前选中的文件 id
    if (this.vault.length) {
      if (this.activeFileId !== '__all__' && !this.findFile(this.activeFileId)) {
        this.activeFileId = this.vault[0].id;
      } else if (isInitialLoad) {
        this.activeFileId = this.vault[0].id;
      }
      // 首次打开时默认展开最近更新的文件
      if (isInitialLoad && this.vault[0]) {
        this.expandedFileIds.add(this.vault[0].id);
      }
    } else {
      this.activeFileId = '__all__';
    }

    // 同步校验两侧已载入的版本引用（防止其它标签页已删除或改名）
    ['a', 'b'].forEach(side => {
      const meta = this.sideMeta[side];
      if (!meta) return;
      const file = this.findFile(meta.fileId);
      const ver = file ? file.versions.find(v => v.id === meta.versionId) : null;
      if (!file || !ver) {
        this.sideMeta[side] = null;
      } else {
        meta.fileName = file.name;
        meta.versionLabel = ver.label;
        const curVal = document.getElementById(`diff-input-${side}`).value;
        meta.dirty = curVal !== ver.content;
        meta.content = ver.content;
      }
    });

    this.renderSideTag('a');
    this.renderSideTag('b');
    this.refreshVaultUI();

    // 首次进入模块且用户尚未手动编辑：
    // 有已存文件 → 自动载入最近文件的最近两版（仅 1 版则载入到 A）；无已存文件 → 载入示例
    if (isInitialLoad && !this.userTouchedEditor) {
      if (this.vault.length) {
        const latestFile = this.vault[0];
        if (latestFile.versions.length >= 2) {
          this.applyVersion(latestFile.id, latestFile.versions[1].id, 'a', true);
          this.applyVersion(latestFile.id, latestFile.versions[0].id, 'b', true);
        } else if (latestFile.versions.length === 1) {
          this.applyVersion(latestFile.id, latestFile.versions[0].id, 'a', true);
          document.getElementById('diff-input-b').value = '';
          this.sideMeta.b = null;
          this.renderSideTag('b');
          this.compute();
        } else {
          this.loadSample(true);
        }
      } else {
        this.loadSample(true);
      }
    } else {
      this.compute();
    }
  },

  normalizeVault(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    raw.forEach(f => {
      if (!f || !f.id || !f.name) return;
      const versions = Array.isArray(f.versions)
        ? f.versions
            .filter(v => v && v.id && typeof v.content === 'string')
            .map((v, idx) => ({
              id: String(v.id),
              seq: Number(v.seq) || (f.versions.length - idx),
              label: String(v.label || `v${Number(v.seq) || (f.versions.length - idx)}`),
              note: String(v.note || ''),
              content: v.content,
              createdAt: Number(v.createdAt) || Date.now(),
              sizeBytes: Number(v.sizeBytes) || new Blob([v.content]).size,
              lines: Number(v.lines) || (v.content ? v.content.split(/\r?\n/).length : 0)
            }))
            .sort((x, y) => (y.createdAt - x.createdAt) || (y.seq - x.seq))
        : [];
      const maxSeq = versions.reduce((m, v) => Math.max(m, v.seq || 0), 0);
      out.push({
        id: String(f.id),
        name: String(f.name),
        createdAt: Number(f.createdAt) || (versions[versions.length - 1]?.createdAt || Date.now()),
        updatedAt: Number(f.updatedAt) || (versions[0]?.createdAt || Date.now()),
        nextSeq: Math.max(Number(f.nextSeq) || 1, maxSeq + 1),
        versions
      });
    });
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out;
  },

  async persistVault() {
    this.vault.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const res = await DiffVaultStore.save(this.vault);
    if (!res.ok) {
      showToast('本地存储空间不足或写入失败，请先点击右下角「导出备份」或清理旧版本', 'error');
    }
    this.refreshVaultUI();
    return res.ok;
  },

  // ---------- 通用辅助 ----------
  findFile(fileId) {
    return this.vault.find(f => f.id === fileId) || null;
  },

  findVersion(fileId, versionId) {
    const f = this.findFile(fileId);
    if (!f) return { file: null, version: null, index: -1 };
    const index = f.versions.findIndex(v => v.id === versionId);
    return { file: f, version: index > -1 ? f.versions[index] : null, index };
  },

  nextLabelForFile(file) {
    if (!file) return 'v1';
    let seq = Math.max(Number(file.nextSeq) || 1, file.versions.length + 1);
    const used = new Set(file.versions.map(v => v.label.toLowerCase()));
    while (used.has(`v${seq}`)) seq++;
    return `v${seq}`;
  },

  formatTime(ts) {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },

  formatShortTime(ts) {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },

  formatSize(bytes) {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  },

  // ---------- 编辑器基础操作 ----------
  loadSample(silent = false) {
    if (!silent) this.userTouchedEditor = true;
    // 示例故意把 env / version 的先后顺序写反，用来说明字段顺序会被自动忽略
    const a = { code: 1, msg: 'ok', data: { env: 'test', version: '1.9.2', features: ['login', 'shop', 'rank'], limits: { dailyGold: 500, teamSize: 5 }, maintenance: false, deprecatedFlag: true } };
    const b = { code: 1, msg: 'ok', data: { version: '2.0.0', env: 'prod', features: ['login', 'shop', 'rank', 'guild'], limits: { dailyGold: 1000, teamSize: 5, guildSize: 30 }, maintenance: null, region: 'cn' } };
    document.getElementById('diff-input-a').value = JSON.stringify(a, null, 2);
    document.getElementById('diff-input-b').value = JSON.stringify(b, null, 2);
    this.sideMeta = { a: null, b: null };
    this.lastImportedName = { a: '', b: '' };
    this.renderSideTag('a');
    this.renderSideTag('b');
    this.refreshVaultUI();
    this.compute();
    if (!silent) showToast('已载入示例，点击「保存版本」可体验按版本归档与对比', 'info');
  },

  onEditorInput(side) {
    this.userTouchedEditor = true;
    const val = document.getElementById(`diff-input-${side}`).value;
    if (this.sideMeta[side]) {
      this.sideMeta[side].dirty = (val !== this.sideMeta[side].content);
      this.renderSideTag(side);
    }
    this.compute();
  },

  swapSides() {
    this.userTouchedEditor = true;
    const ia = document.getElementById('diff-input-a');
    const ib = document.getElementById('diff-input-b');
    const t = ia.value;
    ia.value = ib.value;
    ib.value = t;

    const tm = this.sideMeta.a;
    this.sideMeta.a = this.sideMeta.b;
    this.sideMeta.b = tm;

    const tn = this.lastImportedName.a;
    this.lastImportedName.a = this.lastImportedName.b;
    this.lastImportedName.b = tn;

    this.renderSideTag('a');
    this.renderSideTag('b');
    this.refreshVaultUI();
    this.compute();
  },

  clearSide(side) {
    this.userTouchedEditor = true;
    document.getElementById(`diff-input-${side}`).value = '';
    this.sideMeta[side] = null;
    this.lastImportedName[side] = '';
    this.renderSideTag(side);
    this.refreshVaultUI();
    this.compute();
  },

  async pasteClipboard(side) {
    this.userTouchedEditor = true;
    try {
      const text = await navigator.clipboard.readText();
      document.getElementById(`diff-input-${side}`).value = text;
      this.sideMeta[side] = null;
      this.lastImportedName[side] = '';
      this.renderSideTag(side);
      this.refreshVaultUI();
      this.compute();
    } catch (_) {
      showToast('无法读取剪贴板，请在输入框内手动 Ctrl+V 粘贴', 'error');
    }
  },

  handleFileUpload(e, side) {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) this.readLocalFile(file, side);
  },

  handleDrop(e, side) {
    e.preventDefault();
    e.currentTarget.classList.remove('ring-2', 'ring-blue-500/50', 'ring-orange-500/50');
    const file = e.dataTransfer.files[0];
    if (file) this.readLocalFile(file, side);
  },

  readLocalFile(file, side) {
    this.userTouchedEditor = true;
    const reader = new FileReader();
    reader.onload = (ev) => {
      document.getElementById(`diff-input-${side}`).value = ev.target.result;
      this.sideMeta[side] = null;
      this.lastImportedName[side] = file.name;
      this.renderSideTag(side);
      this.refreshVaultUI();
      this.compute();
      showToast(`已导入「${file.name}」到${side === 'a' ? '左侧 A' : '右侧 B'}，可直接点「存版本」归档`, 'success');
    };
    reader.readAsText(file);
  },

  renderSideTag(side) {
    const tagEl = document.getElementById(`diff-ver-tag-${side}`);
    const lblEl = document.getElementById(`diff-label-${side}`);
    if (!tagEl || !lblEl) return;
    const meta = this.sideMeta[side];
    if (meta) {
      lblEl.classList.add('hidden');
      const dirtyMark = meta.dirty ? ' · 已修改' : '';
      tagEl.textContent = `${meta.fileName} · ${meta.versionLabel}${dirtyMark}`;
      tagEl.title = `${meta.fileName} (${meta.versionLabel})${meta.dirty ? ' — 当前内容相对该保存版本有改动，可点「存版本」存为新版本' : ''}`;
      tagEl.className = meta.dirty
        ? 'text-[11px] font-semibold text-amber-600 dark:text-amber-400 truncate'
        : (side === 'a'
          ? 'text-[11px] font-semibold text-blue-600 dark:text-blue-400 truncate'
          : 'text-[11px] font-semibold text-orange-500 dark:text-orange-400 truncate');
    } else {
      lblEl.classList.remove('hidden');
      if (this.lastImportedName[side]) {
        tagEl.textContent = `本地：${this.lastImportedName[side]}（未归档）`;
        tagEl.title = `导入自本地文件 ${this.lastImportedName[side]}，尚未保存到版本库`;
        tagEl.className = 'text-[11px] text-slate-400 truncate';
      } else {
        tagEl.textContent = '';
        tagEl.title = '';
      }
    }
  },

  styleToggle(el, active) {
    el.className = `px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${active ? 'bg-blue-600 border-blue-500 text-white' : 'bg-white dark:bg-slate-800 border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-400'}`;
  },

  toggleArrayOrder() {
    this.ignoreArrayOrder = !this.ignoreArrayOrder;
    this.styleToggle(document.getElementById('diff-opt-array'), this.ignoreArrayOrder);
    this.compute();
  },

  toggleOnlyDiff() {
    this.onlyDiff = !this.onlyDiff;
    this.styleToggle(document.getElementById('diff-opt-only'), this.onlyDiff);
    this.compute();
  },

  toggleVaultPanel() {
    const panel = document.getElementById('diff-vault-panel');
    const splitter = document.getElementById('diff-vault-splitter');
    const hidden = panel.classList.toggle('hidden');
    if (splitter) splitter.classList.toggle('hidden', hidden);
  },

  // ---------- 文件类型智能识别（JSON / YAML / TOML / ENV / INI / XML / SQL / CONF / MD 等，不确定回退 TXT） ----------
  KNOWN_EXTS: {
    json: { ext: 'json', label: 'JSON', mime: 'application/json;charset=utf-8', badgeCls: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400' },
    yaml: { ext: 'yaml', label: 'YAML', mime: 'application/x-yaml;charset=utf-8', badgeCls: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400' },
    yml:  { ext: 'yml',  label: 'YAML', mime: 'application/x-yaml;charset=utf-8', badgeCls: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400' },
    toml: { ext: 'toml', label: 'TOML', mime: 'text/plain;charset=utf-8', badgeCls: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400' },
    ini:  { ext: 'ini',  label: 'INI',  mime: 'text/plain;charset=utf-8', badgeCls: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400' },
    conf: { ext: 'conf', label: 'CONF', mime: 'text/plain;charset=utf-8', badgeCls: 'bg-cyan-50 text-cyan-600 dark:bg-cyan-500/15 dark:text-cyan-400' },
    cfg:  { ext: 'cfg',  label: 'CFG',  mime: 'text/plain;charset=utf-8', badgeCls: 'bg-cyan-50 text-cyan-600 dark:bg-cyan-500/15 dark:text-cyan-400' },
    env:  { ext: 'env',  label: 'ENV',  mime: 'text/plain;charset=utf-8', badgeCls: 'bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-400' },
    properties: { ext: 'properties', label: 'PROP', mime: 'text/plain;charset=utf-8', badgeCls: 'bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-400' },
    xml:  { ext: 'xml',  label: 'XML',  mime: 'application/xml;charset=utf-8', badgeCls: 'bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400' },
    html: { ext: 'html', label: 'HTML', mime: 'text/html;charset=utf-8', badgeCls: 'bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400' },
    htm:  { ext: 'htm',  label: 'HTML', mime: 'text/html;charset=utf-8', badgeCls: 'bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400' },
    svg:  { ext: 'svg',  label: 'SVG',  mime: 'image/svg+xml;charset=utf-8', badgeCls: 'bg-fuchsia-50 text-fuchsia-600 dark:bg-fuchsia-500/15 dark:text-fuchsia-400' },
    sql:  { ext: 'sql',  label: 'SQL',  mime: 'text/plain;charset=utf-8', badgeCls: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400' },
    sh:   { ext: 'sh',   label: 'SH',   mime: 'text/plain;charset=utf-8', badgeCls: 'bg-teal-50 text-teal-600 dark:bg-teal-500/15 dark:text-teal-400' },
    md:   { ext: 'md',   label: 'MD',   mime: 'text/markdown;charset=utf-8', badgeCls: 'bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400' },
    csv:  { ext: 'csv',  label: 'CSV',  mime: 'text/csv;charset=utf-8', badgeCls: 'bg-lime-50 text-lime-700 dark:bg-lime-500/15 dark:text-lime-400' },
    js:   { ext: 'js',   label: 'JS',   mime: 'application/javascript;charset=utf-8', badgeCls: 'bg-yellow-50 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-400' },
    ts:   { ext: 'ts',   label: 'TS',   mime: 'text/plain;charset=utf-8', badgeCls: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400' },
    py:   { ext: 'py',   label: 'PY',   mime: 'text/plain;charset=utf-8', badgeCls: 'bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400' },
    go:   { ext: 'go',   label: 'GO',   mime: 'text/plain;charset=utf-8', badgeCls: 'bg-cyan-50 text-cyan-600 dark:bg-cyan-500/15 dark:text-cyan-400' },
    java: { ext: 'java', label: 'JAVA', mime: 'text/plain;charset=utf-8', badgeCls: 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400' },
    css:  { ext: 'css',  label: 'CSS',  mime: 'text/css;charset=utf-8', badgeCls: 'bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400' },
    log:  { ext: 'log',  label: 'LOG',  mime: 'text/plain;charset=utf-8', badgeCls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
    txt:  { ext: 'txt',  label: 'TXT',  mime: 'text/plain;charset=utf-8', badgeCls: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' }
  },
  typeCache: new Map(),

  detectFileType(content, fileName = '', cacheKey = '') {
    if (cacheKey && this.typeCache.has(cacheKey)) {
      return this.typeCache.get(cacheKey);
    }
    const res = this._detectFileTypeImpl(content, fileName);
    if (cacheKey) {
      if (this.typeCache.size > 500) this.typeCache.clear();
      this.typeCache.set(cacheKey, res);
    }
    return res;
  },

  _detectFileTypeImpl(content, fileName = '') {
    // 1. 文件名已有明确已知后缀（如 .yaml / .yml / .json / .conf / .toml / .txt）时优先尊重
    const cleanName = String(fileName || '').trim();
    const extMatch = cleanName.match(/^.+\.([a-zA-Z0-9]{1,10})$/);
    if (extMatch) {
      const extKey = extMatch[1].toLowerCase();
      if (this.KNOWN_EXTS[extKey]) return this.KNOWN_EXTS[extKey];
    }

    const raw = String(content || '').replace(/^\uFEFF/, '');
    const trimmed = raw.trim();
    if (!trimmed) return this.KNOWN_EXTS.txt;

    // 2. JSON（对象或数组）
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      const p = this.tryParse(trimmed);
      if (p.ok && p.value !== null && typeof p.value === 'object') {
        return this.KNOWN_EXTS.json;
      }
    }

    // 3. HTML / SVG / XML
    if (/^<!DOCTYPE\s+html\b/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) return this.KNOWN_EXTS.html;
    if (/^<svg[\s>]/i.test(trimmed)) return this.KNOWN_EXTS.svg;
    if (/^<\?xml\b/i.test(trimmed) || /^<[a-zA-Z_][\w:.-]*(?:\s[^>]*)?>[\s\S]*<\/[a-zA-Z_][\w:.-]+>\s*$/.test(trimmed)) {
      return this.KNOWN_EXTS.xml;
    }

    // 4. Shell 脚本
    if (/^#!\s*\/(?:usr\/bin\/env\s+)?(?:ba|z|k|da)?sh\b/i.test(trimmed)) {
      return this.KNOWN_EXTS.sh;
    }

    const rawLines = raw.split(/\r?\n/);
    const nonEmptyLines = rawLines.map(l => l.trim()).filter(Boolean);
    const codeLines = nonEmptyLines.filter(l => !l.startsWith('#') && !l.startsWith('//') && !l.startsWith(';'));

    // 5. Nginx / C 风格大括号配置 (.conf)
    if (/\b(?:server|http|events|upstream|location)\b[^{]*\{[\s\S]*;\s*\}/m.test(trimmed)) {
      return this.KNOWN_EXTS.conf;
    }

    // 6. .env / .toml / .ini / .properties（基于 = 键值对的配置，在 YAML 之前判定）
    const sectionLines = codeLines.filter(l => /^\[[^\[\]\r\n]+\]$/.test(l) || /^\[\[[^\[\]\r\n]+\]\]$/.test(l));
    const eqLines = codeLines.filter(l => /^[a-zA-Z0-9_.-]+\s*=/.test(l));
    const envLines = codeLines.filter(l => /^(?:export\s+)?[A-Z][A-Z0-9_]*\s*=/.test(l));
    const propLines = codeLines.filter(l => /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+\s*=/.test(l));

    if (!sectionLines.length && codeLines.length >= 2 && envLines.length / codeLines.length >= 0.8) {
      return this.KNOWN_EXTS.env;
    }
    if (sectionLines.length >= 1 && eqLines.length >= 1) {
      const hasTomlSyntax = sectionLines.some(l => l.startsWith('[[')) ||
        eqLines.some(l => /=\s*(?:"[^"]*"|'[^']*'|true|false|\[.*\]|\{.*\})\s*(?:#.*)?$/.test(l));
      return hasTomlSyntax ? this.KNOWN_EXTS.toml : this.KNOWN_EXTS.ini;
    }
    if (codeLines.length >= 2 && propLines.length / codeLines.length >= 0.75) {
      return this.KNOWN_EXTS.properties;
    }
    if (codeLines.length >= 2 && eqLines.length / codeLines.length >= 0.8 &&
        eqLines.some(l => /=\s*(?:"[^"]*"|'[^']*'|true|false|\[)/.test(l))) {
      return this.KNOWN_EXTS.toml;
    }

    // 7. YAML（结合 js-yaml 真实解析 + YAML 结构特征，避免普通纯文本与 Markdown 列表误判）
    if (typeof jsyaml !== 'undefined') {
      try {
        const docs = [];
        jsyaml.loadAll(trimmed, doc => docs.push(doc));
        const hasStructuredDoc = docs.some(d => d !== null && typeof d === 'object');
        if (hasStructuredDoc) {
          const kvLines = codeLines.filter(l => /^(?:[a-zA-Z0-9_.-]+|["'][^"']+["'])\s*:(?:\s|$)/.test(l)).length;
          const listLines = codeLines.filter(l => /^-\s+\S/.test(l)).length;
          const hasDocSep = /^---\s*$/m.test(raw);
          const hasIndentBlock = rawLines.some(l => /^(?: {2,}|\t+)(?:(?:[a-zA-Z0-9_.-]+|["'][^"']+["'])\s*:|-\s+\S)/.test(l));
          const looksLikeMarkdown = rawLines.some(l => /^#{2,6}\s+\S/.test(l)) || /^```/m.test(raw) || /\[[^\]]+\]\(https?:\/\/[^)]+\)/.test(raw);
          if (kvLines >= 2 || (kvLines >= 1 && (hasIndentBlock || listLines >= 1 || hasDocSep)) || (listLines >= 2 && !looksLikeMarkdown)) {
            return this.KNOWN_EXTS.yaml;
          }
        }
      } catch (_) {}
    }

    // 8. SQL
    if (/^\s*(?:--.*\n\s*)*(?:SELECT\b[\s\S]+\bFROM\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX|DATABASE|FUNCTION|PROCEDURE)\b|INSERT\s+INTO\b|UPDATE\s+\S+\s+SET\b|DELETE\s+FROM\b|ALTER\s+TABLE\b|DROP\s+(?:TABLE|VIEW|INDEX)\b)/i.test(trimmed)) {
      return this.KNOWN_EXTS.sql;
    }

    // 9. Markdown（在 YAML 之后判定，避免把 YAML 的 # 注释误判为标题）
    const mdHeadings = rawLines.filter(l => /^#{1,6}\s+\S/.test(l)).length;
    if (mdHeadings >= 1) {
      const hasFence = /^```/m.test(raw);
      const hasLink = /\[[^\]]+\]\(https?:\/\/[^)]+\)/.test(raw);
      const hasMdList = rawLines.filter(l => /^\s*(?:[-*+]|\d+\.)\s+\S/.test(l)).length >= 2;
      if (mdHeadings >= 2 || hasFence || hasLink || hasMdList) {
        return this.KNOWN_EXTS.md;
      }
    }

    // 10. CSV（至少 3 行且每行逗号数一致 >= 2）
    if (nonEmptyLines.length >= 3 && nonEmptyLines.length <= 5000) {
      const sample = nonEmptyLines.slice(0, 10);
      const firstCommas = (sample[0].match(/,/g) || []).length;
      if (firstCommas >= 2 && sample.every(l => (l.match(/,/g) || []).length === firstCommas)) {
        return this.KNOWN_EXTS.csv;
      }
    }

    // 不确定一律归为 TXT
    return this.KNOWN_EXTS.txt;
  },

  buildDownloadFilename(file, version) {
    const clean = s => String(s).replace(/[\\/:*?"<>|]+/g, '_').trim();
    const baseName = clean(file.name) || 'file';
    const verPart = clean(version.label) || `v${version.seq}`;
    const detected = this.detectFileType(version.content, file.name, `${version.id}|${file.name}|${version.content.length}`);
    const extMatch = baseName.match(/^(.*)\.([a-zA-Z0-9]{1,10})$/);
    const hasKnownExt = extMatch && extMatch[1] && this.KNOWN_EXTS[extMatch[2].toLowerCase()];
    const filename = hasKnownExt
      ? `${extMatch[1]}_${verPart}.${extMatch[2]}`
      : `${baseName}_${verPart}.${detected.ext}`;
    return { filename, detected };
  },

  // ---------- 文件版本库 UI 刷新与版本载入 ----------
  refreshVaultUI() {
    const totalFiles = this.vault.length;
    const totalVersions = this.vault.reduce((sum, f) => sum + f.versions.length, 0);
    const totalBytes = this.vault.reduce((sum, f) => sum + f.versions.reduce((s, v) => s + (v.sizeBytes || 0), 0), 0);

    const badge = document.getElementById('diff-vault-badge');
    const totalEl = document.getElementById('diff-vault-total');
    if (badge) badge.textContent = String(totalFiles);
    if (totalEl) totalEl.textContent = String(totalFiles);

    const infoEl = document.getElementById('diff-vault-storage-info');
    if (infoEl) {
      infoEl.textContent = totalFiles
        ? `${totalFiles} 个文件 · ${totalVersions} 个版本 · ${this.formatSize(totalBytes)} · ${DiffVaultStore.engine === 'IndexedDB' ? '大容量本地库' : '本地缓存'}`
        : `暂无存档 · ${DiffVaultStore.engine === 'IndexedDB' ? 'IndexedDB 大容量持久化' : 'localStorage 持久化'}`;
    }

    this.renderTopVersionSelects();
    this.renderVaultList();
  },

  renderTopVersionSelects() {
    const fileSel = document.getElementById('diff-file-select');
    const verSelA = document.getElementById('diff-ver-a');
    const verSelB = document.getElementById('diff-ver-b');
    const latestBtn = document.getElementById('diff-latest-btn');
    if (!fileSel || !verSelA || !verSelB) return;

    if (!this.vault.length) {
      fileSel.innerHTML = '<option value="__all__">暂无已存文件</option>';
      fileSel.disabled = true;
      verSelA.innerHTML = '<option value="">请先保存文件版本…</option>';
      verSelB.innerHTML = '<option value="">请先保存文件版本…</option>';
      verSelA.disabled = true;
      verSelB.disabled = true;
      latestBtn.disabled = true;
      return;
    }

    fileSel.disabled = false;
    fileSel.innerHTML =
      this.vault.map(f => `<option value="${f.id}">${escapeHtml(f.name)}（${f.versions.length}版）</option>`).join('') +
      `<option value="__all__">全部文件（跨文件对比）</option>`;
    if (this.activeFileId !== '__all__' && !this.findFile(this.activeFileId)) {
      this.activeFileId = this.vault[0].id;
    }
    fileSel.value = this.activeFileId;

    const buildOptions = (side) => {
      const placeholder = `<option value="">选择${side === 'a' ? ' A 侧' : ' B 侧'}版本…</option>`;
      if (this.activeFileId !== '__all__') {
        const cur = this.findFile(this.activeFileId);
        if (!cur || !cur.versions.length) return '<option value="">该文件暂无版本</option>';
        return placeholder + cur.versions.map(v => {
          const notePart = v.note ? ` · ${v.note.slice(0, 14)}` : '';
          return `<option value="${cur.id}::${v.id}">${escapeHtml(v.label)} · ${this.formatShortTime(v.createdAt)}${escapeHtml(notePart)}</option>`;
        }).join('');
      }
      // 全部文件模式：按文件分组，支持跨文件对比
      return placeholder + this.vault.map(f => {
        if (!f.versions.length) return '';
        const opts = f.versions.map(v => {
          const notePart = v.note ? ` · ${v.note.slice(0, 12)}` : '';
          return `<option value="${f.id}::${v.id}">${escapeHtml(f.name)} · ${escapeHtml(v.label)} (${this.formatShortTime(v.createdAt)})${escapeHtml(notePart)}</option>`;
        }).join('');
        return `<optgroup label="${escapeHtml(f.name)}">${opts}</optgroup>`;
      }).join('');
    };

    ['a', 'b'].forEach(side => {
      const sel = side === 'a' ? verSelA : verSelB;
      sel.innerHTML = buildOptions(side);
      sel.disabled = false;
      const meta = this.sideMeta[side];
      const key = meta ? `${meta.fileId}::${meta.versionId}` : '';
      if (key && Array.from(sel.options).some(o => o.value === key)) {
        sel.value = key;
      } else {
        sel.value = '';
      }
    });

    const curFile = this.activeFileId === '__all__' ? this.vault[0] : this.findFile(this.activeFileId);
    latestBtn.disabled = !curFile || curFile.versions.length < 2;
  },

  onSelectFile(fileId) {
    this.activeFileId = fileId;
    if (fileId !== '__all__') {
      this.expandedFileIds.add(fileId);
      const file = this.findFile(fileId);
      // 切换文件后若该文件有 >= 2 版，直接载入最近两版便于立刻查看变化；仅有 1 版则载入到 A
      if (file && file.versions.length >= 2) {
        this.applyVersion(file.id, file.versions[1].id, 'a', true);
        this.applyVersion(file.id, file.versions[0].id, 'b', true);
        showToast(`已切换至「${file.name}」，载入 ${file.versions[1].label} → A，${file.versions[0].label} → B`, 'info');
        return;
      } else if (file && file.versions.length === 1) {
        // 若右侧 B 之前载入的是其它文件的版本，清空 B 避免误对比两个无关文件；若 B 是用户手贴的新草稿则保留
        if (this.sideMeta.b && this.sideMeta.b.fileId !== file.id) {
          document.getElementById('diff-input-b').value = '';
          this.sideMeta.b = null;
          this.lastImportedName.b = '';
          this.renderSideTag('b');
        }
        this.applyVersion(file.id, file.versions[0].id, 'a', true);
        showToast(`已切换至「${file.name}」，已将 ${file.versions[0].label} 载入左侧 A，右侧 B 可粘贴新版本`, 'info');
        return;
      }
    }
    this.refreshVaultUI();
  },

  applyVersionKey(compositeKey, side) {
    const sep = compositeKey.indexOf('::');
    if (sep === -1) return;
    this.applyVersion(compositeKey.slice(0, sep), compositeKey.slice(sep + 2), side, false);
  },

  applyVersion(fileId, versionId, side, silent = false) {
    const { file, version } = this.findVersion(fileId, versionId);
    if (!file || !version) return;
    this.userTouchedEditor = true;
    document.getElementById(`diff-input-${side}`).value = version.content;
    this.sideMeta[side] = {
      fileId: file.id,
      versionId: version.id,
      fileName: file.name,
      versionLabel: version.label,
      content: version.content,
      dirty: false
    };
    this.lastImportedName[side] = file.name;
    this.expandedFileIds.add(file.id);
    // 同步顶部文件选择器：两侧为不同文件时切到「全部文件（跨文件对比）」，否则对齐当前文件
    const other = this.sideMeta[side === 'a' ? 'b' : 'a'];
    if (other && other.fileId !== file.id) {
      this.activeFileId = '__all__';
    } else {
      this.activeFileId = file.id;
    }
    this.renderSideTag(side);
    this.refreshVaultUI();
    this.compute();
    if (!silent) {
      showToast(`已载入「${file.name} · ${version.label}」到${side === 'a' ? '左侧 A' : '右侧 B'}`, 'success');
    }
  },

  compareLatestVersions(fileId = null) {
    const targetId = fileId || (this.activeFileId === '__all__' ? (this.vault[0] && this.vault[0].id) : this.activeFileId);
    const file = this.findFile(targetId);
    if (!file || file.versions.length < 2) {
      showToast('该文件至少需要保存 2 个版本才能对比最近两版', 'warning');
      return;
    }
    this.activeFileId = file.id;
    this.expandedFileIds.add(file.id);
    this.applyVersion(file.id, file.versions[1].id, 'a', true);
    this.applyVersion(file.id, file.versions[0].id, 'b', true);
    showToast(`已对比「${file.name}」：${file.versions[1].label} (A) vs ${file.versions[0].label} (B)`, 'success');
  },

  compareWithPrevious(fileId, versionId) {
    const { file, version, index } = this.findVersion(fileId, versionId);
    if (!file || !version) return;
    const prev = file.versions[index + 1];
    if (!prev) {
      showToast('这已经是最早的一个版本', 'info');
      return;
    }
    this.activeFileId = file.id;
    this.applyVersion(file.id, prev.id, 'a', true);
    this.applyVersion(file.id, version.id, 'b', true);
    showToast(`已对比「${file.name}」：${prev.label} (A) vs ${version.label} (B)`, 'success');
  },

  // ---------- 右侧文件版本库面板渲染 ----------
  onVaultSearch(val) {
    this.vaultSearch = val.trim().toLowerCase();
    this.renderVaultList();
  },

  toggleFileExpand(fileId) {
    if (this.expandedFileIds.has(fileId)) {
      this.expandedFileIds.delete(fileId);
    } else {
      this.expandedFileIds.add(fileId);
      this.activeFileId = fileId;
      this.renderTopVersionSelects();
    }
    this.renderVaultList();
  },

  renderVaultList() {
    const el = document.getElementById('diff-vault-list');
    if (!el) return;

    if (!this.vault.length) {
      el.innerHTML = `<div class="text-center py-8 px-3 text-[11px] text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl leading-relaxed space-y-2">
        <div class="font-semibold text-slate-500 dark:text-slate-300">暂无已保存的文件版本</div>
        <div>在左侧粘贴或拖入文件后，点击<span class="text-rose-500 font-semibold">「保存版本」</span>即可按 v1 / v2 / v3 归档留存，随时回溯对比、复制或下载。</div>
      </div>`;
      return;
    }

    const kw = this.vaultSearch;
    const matchedFiles = this.vault.filter(f => {
      if (!kw) return true;
      if (f.name.toLowerCase().includes(kw)) return true;
      return f.versions.some(v => v.label.toLowerCase().includes(kw) || v.note.toLowerCase().includes(kw));
    });

    if (!matchedFiles.length) {
      el.innerHTML = `<div class="text-center py-8 text-[11px] text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">未找到匹配「${escapeHtml(this.vaultSearch)}」的文件或版本</div>`;
      return;
    }

    el.innerHTML = matchedFiles.map(file => {
      const isExpanded = kw ? true : this.expandedFileIds.has(file.id);
      const isSelected = this.activeFileId === file.id;
      const visibleVersions = kw && !file.name.toLowerCase().includes(kw)
        ? file.versions.filter(v => v.label.toLowerCase().includes(kw) || v.note.toLowerCase().includes(kw))
        : file.versions;

      const latestVer = file.versions[0];
      const fileType = latestVer
        ? this.detectFileType(latestVer.content, file.name, `${latestVer.id}|${file.name}|${latestVer.content.length}`)
        : this.KNOWN_EXTS.txt;
      const versionsHtml = isExpanded ? `<div class="px-2 pb-2 space-y-1.5">${visibleVersions.map(v => {
        const realIdx = file.versions.findIndex(x => x.id === v.id);
        const hasPrev = realIdx > -1 && realIdx < file.versions.length - 1;
        const isA = this.sideMeta.a && this.sideMeta.a.fileId === file.id && this.sideMeta.a.versionId === v.id;
        const isB = this.sideMeta.b && this.sideMeta.b.fileId === file.id && this.sideMeta.b.versionId === v.id;
        const { filename: dlName, detected: verType } = this.buildDownloadFilename(file, v);
        const cardHighlight = isA || isB
          ? 'border-blue-400/70 dark:border-blue-500/50 bg-blue-50/40 dark:bg-blue-500/5'
          : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/60 hover:border-rose-400/60';

        return `
          <div class="p-2 rounded-xl border ${cardHighlight} transition-colors">
            <div class="flex items-center gap-1.5">
              <span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold font-mono bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400 shrink-0">${escapeHtml(v.label)}</span>
              ${isA ? '<span class="px-1 py-0.2 rounded text-[9px] font-bold bg-blue-500/15 text-blue-600 dark:text-blue-400 shrink-0">A</span>' : ''}
              ${isB ? '<span class="px-1 py-0.2 rounded text-[9px] font-bold bg-orange-500/15 text-orange-600 dark:text-orange-400 shrink-0">B</span>' : ''}
              <span class="font-mono text-[10px] text-slate-400 ml-auto shrink-0" title="${this.formatTime(v.createdAt)}">${this.formatShortTime(v.createdAt)}</span>
            </div>
            ${v.note ? `<div class="mt-1 text-[11px] text-slate-700 dark:text-slate-200 break-words leading-snug" title="${escapeHtml(v.note)}">${escapeHtml(v.note)}</div>` : ''}
            <div class="mt-1 text-[10px] font-mono text-slate-400 flex items-center justify-between gap-1">
              <span>${v.lines} 行 · ${this.formatSize(v.sizeBytes)}</span>
              <span class="px-1 py-0.2 rounded text-[9px] font-bold ${verType.badgeCls}">.${escapeHtml(verType.ext)}</span>
            </div>
            <div class="mt-1.5 flex flex-wrap items-center gap-1">
              <button onclick="DiffModule.applyVersion('${file.id}','${v.id}','a')" title="载入到左侧 A" class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 hover:bg-blue-600 hover:text-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer">设为A</button>
              <button onclick="DiffModule.applyVersion('${file.id}','${v.id}','b')" title="载入到右侧 B" class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 hover:bg-orange-500 hover:text-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer">设为B</button>
              ${hasPrev ? `<button onclick="DiffModule.compareWithPrevious('${file.id}','${v.id}')" title="与上一个版本对比（上版→A，此版→B）" class="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-blue-50 hover:bg-blue-600 hover:text-white dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 transition-colors cursor-pointer">比上版</button>` : ''}
              <button onclick="DiffModule.copyVersion('${file.id}','${v.id}')" title="复制该版本完整内容" class="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-slate-100 hover:bg-emerald-600 hover:text-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer">复制</button>
              <button onclick="DiffModule.downloadVersion('${file.id}','${v.id}')" title="下载为 ${escapeHtml(dlName)}" class="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-slate-100 hover:bg-slate-700 hover:text-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer">下载</button>
              <button onclick="DiffModule.openEditVerModal('${file.id}','${v.id}')" title="修改版本号或备注" class="ml-auto px-1 py-0.5 rounded text-[10px] text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">✎</button>
              <button onclick="DiffModule.deleteVersion('${file.id}','${v.id}')" title="删除该版本" class="px-1 py-0.5 rounded text-[10px] text-slate-400 hover:text-red-500 cursor-pointer">✕</button>
            </div>
          </div>
        `;
      }).join('')}</div>` : '';

      return `
        <div class="rounded-xl border ${isSelected ? 'border-rose-400/60 dark:border-rose-500/40 bg-rose-50/20 dark:bg-rose-500/[0.04]' : 'border-slate-200/90 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40'} overflow-hidden transition-colors">
          <div onclick="DiffModule.toggleFileExpand('${file.id}')" class="group px-2.5 py-2 cursor-pointer select-none">
            <div class="flex items-center gap-1.5">
              <svg class="w-3 h-3 shrink-0 text-slate-400 transition-transform duration-150 ${isExpanded ? '' : '-rotate-90'}" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="text-xs font-bold text-slate-800 dark:text-slate-100 flex-1 min-w-0 truncate" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
              <span class="px-1.5 py-0.2 rounded text-[9px] font-bold font-mono shrink-0 ${fileType.badgeCls}" title="自动识别文件类型：.${escapeHtml(fileType.ext)}">${escapeHtml(fileType.label)}</span>
              <span class="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">${file.versions.length}版</span>
            </div>
            <div class="mt-1 pl-4 flex items-center justify-between gap-1.5 text-[10px] text-slate-400">
              <span class="truncate">${latestVer ? `最新 ${escapeHtml(latestVer.label)} · ${this.formatShortTime(latestVer.createdAt)}` : '空文件'}</span>
              <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()">
                ${file.versions.length >= 2 ? `<button onclick="DiffModule.compareLatestVersions('${file.id}')" title="对比最近两版" class="px-1.5 py-0.5 rounded bg-blue-500/10 hover:bg-blue-600 hover:text-white text-blue-600 dark:text-blue-400 font-semibold transition-colors cursor-pointer">对比</button>` : ''}
                <button onclick="DiffModule.renameFile('${file.id}')" title="重命名文件" class="px-1 py-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">改名</button>
                <button onclick="DiffModule.deleteFile('${file.id}')" title="删除整个文件及全部版本" class="px-1 py-0.5 rounded hover:bg-red-50 dark:hover:bg-red-500/10 text-slate-400 hover:text-red-500 cursor-pointer">删</button>
              </div>
            </div>
          </div>
          ${versionsHtml}
        </div>
      `;
    }).join('');
  },

  // ---------- 保存新版本弹窗逻辑 ----------
  openSaveModal(preferredSide = null) {
    const valA = document.getElementById('diff-input-a').value;
    const valB = document.getElementById('diff-input-b').value;
    if (!valA.trim() && !valB.trim()) {
      showToast('左右两侧内容均为空，请先输入或导入要保存的文件内容', 'warning');
      return;
    }
    // 自动推断默认来源：优先指定侧，否则优先右侧 B（通常是待归档的新版本），B 为空则选 A
    let src = preferredSide;
    if (!src) src = valB.trim() ? 'b' : 'a';
    if (src === 'a' && !valA.trim()) src = 'b';
    if (src === 'b' && !valB.trim()) src = 'a';

    this.saveModalState.source = src;
    this.saveModalState.mode = this.vault.length ? 'existing' : 'new';

    // 填充来源按钮统计
    const stat = s => (s.trim() ? `${s.split(/\r?\n/).length} 行 · ${s.length} 字符` : '空（不可选）');
    document.getElementById('diff-save-src-a-meta').textContent = stat(valA);
    document.getElementById('diff-save-src-b-meta').textContent = stat(valB);

    // 填充已有文件下拉列表
    const sel = document.getElementById('diff-save-file-select');
    sel.innerHTML = this.vault.map(f => {
      const latest = f.versions[0] ? `当前最新 ${f.versions[0].label}` : '暂无版本';
      return `<option value="${f.id}">${escapeHtml(f.name)}（${latest}）</option>`;
    }).join('');

    // 智能预选目标文件：优先本侧已关联文件 → 对侧已关联文件 → 当前顶部选中文件 → 最近更新的文件
    const opposite = src === 'a' ? 'b' : 'a';
    const guessFileId =
      (this.sideMeta[src] && this.findFile(this.sideMeta[src].fileId)?.id) ||
      (this.sideMeta[opposite] && this.findFile(this.sideMeta[opposite].fileId)?.id) ||
      (this.activeFileId !== '__all__' && this.findFile(this.activeFileId)?.id) ||
      (this.vault[0] && this.vault[0].id) ||
      '';
    if (guessFileId) sel.value = guessFileId;

    // 若导入过本地文件名且在新建模式，预填文件名
    const suggestedName = this.lastImportedName[src] || this.lastImportedName[opposite] || '';
    document.getElementById('diff-save-file-name').value = suggestedName;
    document.getElementById('diff-save-ver-note').value = '';

    this.syncSaveModalUI(true);
    document.getElementById('diff-save-modal').classList.remove('hidden');

    // 聚焦最可能需要输入的框（新建文件聚焦文件名，追加版本聚焦备注框便于直接回车秒存）
    setTimeout(() => {
      const focusEl = this.saveModalState.mode === 'new'
        ? document.getElementById('diff-save-file-name')
        : document.getElementById('diff-save-ver-note');
      if (focusEl) focusEl.focus();
    }, 30);
  },

  closeSaveModal() {
    document.getElementById('diff-save-modal').classList.add('hidden');
  },

  setSaveSource(side) {
    const val = document.getElementById(`diff-input-${side}`).value;
    if (!val.trim()) {
      showToast(`${side === 'a' ? '左侧 A' : '右侧 B'}内容为空`, 'warning');
      return;
    }
    this.saveModalState.source = side;
    this.syncSaveModalUI(false);
  },

  setSaveMode(mode) {
    if (mode === 'existing' && !this.vault.length) {
      showToast('当前还没有已存文件，请先新建文件', 'info');
      mode = 'new';
    }
    this.saveModalState.mode = mode;
    this.syncSaveModalUI(true);
    if (mode === 'new') {
      setTimeout(() => document.getElementById('diff-save-file-name').focus(), 20);
    }
  },

  onSaveTargetChange() {
    this.syncSaveModalUI(true);
  },

  syncSaveModalUI(resetVersionLabel = false) {
    const { source, mode } = this.saveModalState;
    const activeSrcCls = 'px-3 py-2 rounded-xl border-2 border-rose-500 bg-rose-50/60 dark:bg-rose-500/10 text-left transition-all cursor-pointer';
    const idleSrcCls = 'px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-950/50 hover:border-slate-300 dark:hover:border-slate-600 text-left transition-all cursor-pointer';
    document.getElementById('diff-save-src-a').className = source === 'a' ? activeSrcCls : idleSrcCls;
    document.getElementById('diff-save-src-b').className = source === 'b' ? activeSrcCls : idleSrcCls;

    const activeModeCls = 'px-2.5 py-1 rounded-md text-[11px] font-semibold bg-white dark:bg-slate-800 text-rose-600 dark:text-rose-400 shadow-2xs cursor-pointer transition-all';
    const idleModeCls = 'px-2.5 py-1 rounded-md text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white cursor-pointer transition-all';
    const existBtn = document.getElementById('diff-save-mode-existing');
    const newBtn = document.getElementById('diff-save-mode-new');
    existBtn.className = mode === 'existing' ? activeModeCls : idleModeCls;
    newBtn.className = mode === 'new' ? activeModeCls : idleModeCls;
    existBtn.disabled = !this.vault.length;
    existBtn.classList.toggle('opacity-40', !this.vault.length);

    document.getElementById('diff-save-existing-wrap').classList.toggle('hidden', mode !== 'existing');
    document.getElementById('diff-save-new-wrap').classList.toggle('hidden', mode !== 'new');

    const content = document.getElementById(`diff-input-${source}`).value;
    const verInput = document.getElementById('diff-save-ver-label');
    const dupWarn = document.getElementById('diff-save-dup-warn');

    if (mode === 'existing') {
      const targetFile = this.findFile(document.getElementById('diff-save-file-select').value);
      if (resetVersionLabel) verInput.value = this.nextLabelForFile(targetFile);
      // 检查是否与最新版本内容完全一致
      if (targetFile && targetFile.versions[0] && targetFile.versions[0].content === content) {
        dupWarn.textContent = `提示：待保存内容与「${targetFile.name}」的最新版本 ${targetFile.versions[0].label} 完全一致（如仍需留档可直接保存）。`;
        dupWarn.classList.remove('hidden');
      } else {
        dupWarn.classList.add('hidden');
      }
    } else {
      if (resetVersionLabel) verInput.value = 'v1';
      dupWarn.classList.add('hidden');
    }

    const preview = content.length > 400 ? content.slice(0, 400) + '\n…' : content;
    document.getElementById('diff-save-preview').textContent = preview || '(空)';
    this.updateSaveTypeBadge();
  },

  updateSaveTypeBadge() {
    const badge = document.getElementById('diff-save-type-badge');
    if (!badge) return;
    const { source, mode } = this.saveModalState;
    const content = document.getElementById(`diff-input-${source}`).value;
    if (!content.trim()) {
      badge.classList.add('hidden');
      return;
    }
    let nameHint = '';
    if (mode === 'new') {
      nameHint = document.getElementById('diff-save-file-name').value.trim();
    } else {
      const f = this.findFile(document.getElementById('diff-save-file-select').value);
      nameHint = f ? f.name : '';
    }
    const detected = this.detectFileType(content, nameHint);
    badge.textContent = `自动识别：${detected.label} (.${detected.ext})`;
    badge.className = `px-1.5 py-0.5 rounded-md text-[10px] font-bold font-mono ${detected.badgeCls}`;
  },

  async confirmSaveVersion() {
    const { source, mode } = this.saveModalState;
    const content = document.getElementById(`diff-input-${source}`).value;
    if (!content.trim()) {
      showToast('待保存的内容为空，无法保存', 'warning');
      return;
    }

    let targetFile = null;
    let isNewFile = false;
    if (mode === 'new') {
      const name = document.getElementById('diff-save-file-name').value.trim();
      if (!name) {
        showToast('请输入要保存的文件名', 'warning');
        document.getElementById('diff-save-file-name').focus();
        return;
      }
      const dup = this.vault.find(f => f.name.toLowerCase() === name.toLowerCase());
      if (dup) {
        showToast(`已存在同名文件「${dup.name}」，请切换到「追加到已有文件」或更换名称`, 'warning');
        return;
      }
      const now = Date.now();
      targetFile = {
        id: `file_${now}_${Math.random().toString(36).slice(2, 7)}`,
        name,
        createdAt: now,
        updatedAt: now,
        nextSeq: 1,
        versions: []
      };
      isNewFile = true;
    } else {
      targetFile = this.findFile(document.getElementById('diff-save-file-select').value);
      if (!targetFile) {
        showToast('请选择目标文件', 'warning');
        return;
      }
    }

    const label = document.getElementById('diff-save-ver-label').value.trim() || this.nextLabelForFile(targetFile);
    if (!isNewFile && targetFile.versions.some(v => v.label.toLowerCase() === label.toLowerCase())) {
      showToast(`「${targetFile.name}」已存在版本号「${label}」，请更换版本号`, 'warning');
      document.getElementById('diff-save-ver-label').focus();
      return;
    }
    if (isNewFile) this.vault.unshift(targetFile);
    const note = document.getElementById('diff-save-ver-note').value.trim();
    const now = Date.now();
    const seq = targetFile.nextSeq || (targetFile.versions.length + 1);
    const newVer = {
      id: `ver_${now}_${Math.random().toString(36).slice(2, 7)}`,
      seq,
      label,
      note,
      content,
      createdAt: now,
      sizeBytes: new Blob([content]).size,
      lines: content.split(/\r?\n/).length
    };

    targetFile.versions.unshift(newVer);
    targetFile.nextSeq = seq + 1;
    targetFile.updatedAt = now;

    this.activeFileId = targetFile.id;
    this.expandedFileIds.add(targetFile.id);
    this.sideMeta[source] = {
      fileId: targetFile.id,
      versionId: newVer.id,
      fileName: targetFile.name,
      versionLabel: newVer.label,
      content,
      dirty: false
    };
    this.lastImportedName[source] = targetFile.name;

    const ok = await this.persistVault();
    this.renderSideTag(source);
    this.compute();
    this.closeSaveModal();

    if (ok) {
      showToast(`已保存「${targetFile.name} · ${newVer.label}」`, 'success');
    }
  },

  // ---------- 文件 / 版本管理操作（复制、下载、编辑、重命名、删除、备份） ----------
  copyVersion(fileId, versionId) {
    const { file, version } = this.findVersion(fileId, versionId);
    if (!file || !version) return;
    copyTextSafe(version.content, `已复制「${file.name} · ${version.label}」完整内容`);
  },

  downloadVersion(fileId, versionId) {
    const { file, version } = this.findVersion(fileId, versionId);
    if (!file || !version) return;
    const { filename, detected } = this.buildDownloadFilename(file, version);
    const blob = new Blob([version.content], { type: detected.mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已下载 ${filename}`, 'success');
  },

  openEditVerModal(fileId, versionId) {
    const { file, version } = this.findVersion(fileId, versionId);
    if (!file || !version) return;
    this.editVerState = { fileId, versionId };
    document.getElementById('diff-edit-ver-meta').textContent = `所属文件：${file.name} · 保存于 ${this.formatTime(version.createdAt)}`;
    document.getElementById('diff-edit-ver-label').value = version.label;
    document.getElementById('diff-edit-ver-note').value = version.note || '';
    document.getElementById('diff-edit-ver-modal').classList.remove('hidden');
    setTimeout(() => document.getElementById('diff-edit-ver-note').focus(), 30);
  },

  closeEditVerModal() {
    document.getElementById('diff-edit-ver-modal').classList.add('hidden');
    this.editVerState = null;
  },

  async confirmEditVersion() {
    if (!this.editVerState) return;
    const { file, version } = this.findVersion(this.editVerState.fileId, this.editVerState.versionId);
    if (!file || !version) {
      this.closeEditVerModal();
      return;
    }
    const newLabel = document.getElementById('diff-edit-ver-label').value.trim();
    if (!newLabel) {
      showToast('版本号不能为空', 'warning');
      return;
    }
    if (file.versions.some(v => v.id !== version.id && v.label.toLowerCase() === newLabel.toLowerCase())) {
      showToast(`「${file.name}」已存在版本号「${newLabel}」，请更换版本号`, 'warning');
      return;
    }
    version.label = newLabel;
    version.note = document.getElementById('diff-edit-ver-note').value.trim();
    ['a', 'b'].forEach(side => {
      if (this.sideMeta[side] && this.sideMeta[side].versionId === version.id) {
        this.sideMeta[side].versionLabel = version.label;
        this.renderSideTag(side);
      }
    });
    await this.persistVault();
    this.compute();
    this.closeEditVerModal();
    showToast(`已更新版本信息：${file.name} · ${version.label}`, 'success');
  },

  async renameFile(fileId) {
    const file = this.findFile(fileId);
    if (!file) return;
    const newName = (window.prompt(`重命名文件「${file.name}」`, file.name) || '').trim();
    if (!newName || newName === file.name) return;
    if (this.vault.some(f => f.id !== file.id && f.name.toLowerCase() === newName.toLowerCase())) {
      showToast('已存在同名文件', 'warning');
      return;
    }
    file.name = newName;
    ['a', 'b'].forEach(side => {
      if (this.sideMeta[side] && this.sideMeta[side].fileId === file.id) {
        this.sideMeta[side].fileName = newName;
        this.renderSideTag(side);
      }
    });
    await this.persistVault();
    this.compute();
    showToast(`文件已重命名为「${newName}」`, 'success');
  },

  async deleteVersion(fileId, versionId) {
    const { file, version } = this.findVersion(fileId, versionId);
    if (!file || !version) return;
    const isLast = file.versions.length === 1;
    const tip = isLast
      ? `确定删除「${file.name}」的最后一个版本 ${version.label} 吗？删除后该文件记录也将一并移除。`
      : `确定删除「${file.name} · ${version.label}」吗？此操作不可恢复。`;
    if (!window.confirm(tip)) return;

    file.versions = file.versions.filter(v => v.id !== versionId);
    if (!file.versions.length) {
      this.vault = this.vault.filter(f => f.id !== fileId);
      this.expandedFileIds.delete(fileId);
      if (this.activeFileId === fileId) {
        this.activeFileId = this.vault[0] ? this.vault[0].id : '__all__';
      }
    } else {
      file.updatedAt = file.versions[0].createdAt;
    }
    ['a', 'b'].forEach(side => {
      if (this.sideMeta[side] && this.sideMeta[side].versionId === versionId) {
        this.sideMeta[side] = null;
        this.renderSideTag(side);
      }
    });
    await this.persistVault();
    this.compute();
    showToast(`已删除版本 ${version.label}`, 'info');
  },

  async deleteFile(fileId) {
    const file = this.findFile(fileId);
    if (!file) return;
    if (!window.confirm(`确定删除文件「${file.name}」及其全部 ${file.versions.length} 个版本吗？此操作不可恢复（建议先导出备份）。`)) return;
    this.vault = this.vault.filter(f => f.id !== fileId);
    this.expandedFileIds.delete(fileId);
    if (this.activeFileId === fileId) {
      this.activeFileId = this.vault[0] ? this.vault[0].id : '__all__';
    }
    ['a', 'b'].forEach(side => {
      if (this.sideMeta[side] && this.sideMeta[side].fileId === fileId) {
        this.sideMeta[side] = null;
        this.renderSideTag(side);
      }
    });
    await this.persistVault();
    this.compute();
    showToast(`已删除文件「${file.name}」`, 'info');
  },

  exportVault() {
    if (!this.vault.length) {
      showToast('当前没有可导出的已保存文件', 'warning');
      return;
    }
    const payload = {
      schema: 'devstudio-diff-vault',
      version: 1,
      exportedAt: Date.now(),
      files: this.vault
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `devstudio-diff-versions-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出文件版本库备份 JSON', 'success');
  },

  handleVaultImport(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        const list = Array.isArray(parsed)
          ? parsed
          : (parsed && parsed.schema === 'devstudio-diff-vault' && Array.isArray(parsed.files) ? parsed.files : null);
        if (!list) throw new Error('不是有效的文件版本库备份 JSON');

        const imported = this.normalizeVault(list);
        let addedFiles = 0;
        let addedVersions = 0;

        imported.forEach(impFile => {
          const exist = this.vault.find(f => f.id === impFile.id || f.name.toLowerCase() === impFile.name.toLowerCase());
          if (!exist) {
            this.vault.push(impFile);
            addedFiles++;
            addedVersions += impFile.versions.length;
          } else {
            const existVerIds = new Set(exist.versions.map(v => v.id));
            impFile.versions.forEach(v => {
              if (!existVerIds.has(v.id)) {
                exist.versions.push(v);
                existVerIds.add(v.id);
                addedVersions++;
              }
            });
            exist.versions.sort((x, y) => (y.createdAt - x.createdAt) || (y.seq - x.seq));
            const maxSeq = exist.versions.reduce((m, v) => Math.max(m, v.seq || 0), 0);
            exist.nextSeq = Math.max(exist.nextSeq || 1, maxSeq + 1);
            exist.updatedAt = Math.max(exist.updatedAt || 0, exist.versions[0]?.createdAt || 0);
          }
        });

        if (this.vault.length && this.activeFileId === '__all__') {
          this.activeFileId = this.vault[0].id;
          this.expandedFileIds.add(this.vault[0].id);
        }
        await this.persistVault();
        showToast(`导入完成：新增 ${addedFiles} 个文件，${addedVersions} 个版本`, addedVersions ? 'success' : 'info');
      } catch (err) {
        showToast('导入失败：' + (err && err.message ? err.message : '文件格式错误'), 'error');
      }
    };
    reader.readAsText(file);
  },

  async clearVault() {
    if (!this.vault.length) {
      showToast('当前版本库已为空', 'info');
      return;
    }
    const totalVers = this.vault.reduce((s, f) => s + f.versions.length, 0);
    if (!window.confirm(`确定清空全部 ${this.vault.length} 个文件（共 ${totalVers} 个版本）吗？此操作不可恢复（建议先导出备份）。`)) return;
    this.vault = [];
    this.activeFileId = '__all__';
    this.expandedFileIds.clear();
    this.sideMeta = { a: null, b: null };
    this.renderSideTag('a');
    this.renderSideTag('b');
    await this.persistVault();
    this.compute();
    showToast('已清空文件版本库', 'success');
  },

  // ---------- 对比计算 ----------
  tryParse(s) {
    try { return { ok: true, value: JSON.parse(s) }; } catch (_) { return { ok: false }; }
  },

  compute() {
    const a = document.getElementById('diff-input-a').value;
    const b = document.getElementById('diff-input-b').value;
    const meta = s => (s.trim() ? `${s.split(/\r?\n/).length} 行 · ${s.length} 字符` : '空');
    document.getElementById('diff-meta-a').textContent = meta(a);
    document.getElementById('diff-meta-b').textContent = meta(b);

    let rows, mode;
    // 空的一侧按「该侧不存在」处理，这样另一侧会整体显示为新增 / 删除
    const pa = a.trim() ? this.tryParse(a) : { ok: true, value: undefined };
    const pb = b.trim() ? this.tryParse(b) : { ok: true, value: undefined };

    const fmtA = document.getElementById('diff-fmt-a');
    const fmtB = document.getElementById('diff-fmt-b');
    const renderFmtBadge = (el, text, side) => {
      if (!el) return;
      if (!text.trim()) {
        el.textContent = '';
        el.className = 'text-[10px]';
        return;
      }
      // 编辑器底部始终优先按实时正文内容识别（仅在正文未改动且明确关联已存文件时辅助参考文件名）
      const hintName = (this.sideMeta[side] && !this.sideMeta[side].dirty) ? this.sideMeta[side].fileName : '';
      const t = this.detectFileType(text, hintName);
      el.textContent = `${t.label} (.${t.ext})`;
      el.className = `px-1.5 py-0.2 rounded text-[10px] font-bold font-mono ${t.badgeCls}`;
    };
    renderFmtBadge(fmtA, a, 'a');
    renderFmtBadge(fmtB, b, 'b');

    if (pa.ok && pb.ok) {
      rows = this.diffJson(pa.value, pb.value, '$');
      mode = 'JSON 结构对比';
    } else {
      rows = this.diffText(a, b);
      mode = '按行文本对比';
    }
    this.rows = rows;
    this.render(rows, mode);
  },

  clip(s) {
    s = String(s);
    return s.length > 600 ? `${s.slice(0, 600)} …（共 ${s.length} 字符）` : s;
  },

  joinPath(path, k) {
    return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? `${path}.${k}` : `${path}["${k}"]`;
  },

  fmtVal(v) {
    return v === undefined ? '' : JSON.stringify(v);
  },

  sortKeys(v) {
    if (Array.isArray(v)) return v.map(x => this.sortKeys(x));
    if (!isPlainObj(v)) return v;
    const o = {};
    Object.keys(v).sort().forEach(k => { o[k] = this.sortKeys(v[k]); });
    return o;
  },

  // JSON 结构对比：对象按键名比较（与字段顺序无关），数组默认按下标比较
  diffJson(a, b, path) {
    // 缺失的一侧按同类型空容器展开，使子项逐条显示为新增 / 删除
    if (a === undefined && (Array.isArray(b) || isPlainObj(b))) a = Array.isArray(b) ? [] : {};
    if (b === undefined && (Array.isArray(a) || isPlainObj(a))) b = Array.isArray(a) ? [] : {};
    if (a === undefined || b === undefined) {
      return [a === undefined ? { type: 'added', path, a: '', b: this.fmtVal(b) } : { type: 'removed', path, a: this.fmtVal(a), b: '' }];
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return this.ignoreArrayOrder ? this.diffArrayUnordered(a, b, path) : this.diffArrayByIndex(a, b, path);
    }
    if (isPlainObj(a) && isPlainObj(b)) {
      const out = [];
      Array.from(new Set([...Object.keys(a), ...Object.keys(b)]))
        .forEach(k => out.push(...this.diffJson(a[k], b[k], this.joinPath(path, k))));
      return out;
    }
    const same = !Array.isArray(a) && !Array.isArray(b) && !isPlainObj(a) && !isPlainObj(b) && JSON.stringify(a) === JSON.stringify(b);
    return [{ type: same ? 'same' : 'modified', path, a: this.fmtVal(a), b: this.fmtVal(b) }];
  },

  diffArrayByIndex(a, b, path) {
    const out = [];
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      out.push(...this.diffJson(i < a.length ? a[i] : undefined, i < b.length ? b[i] : undefined, `${path}[${i}]`));
    }
    return out;
  },

  // 数组元素按「内容」配对而不是按下标：先配完全相同的项，再按公共身份键（id / key / name…）配对，剩余的按原顺序配对
  diffArrayUnordered(a, b, path) {
    const canon = v => JSON.stringify(this.sortKeys(v));
    const bk = b.map(canon);
    const usedB = new Array(b.length).fill(false);
    const pairs = [];
    let restA = [];
    a.forEach((av, ai) => {
      const key = canon(av);
      const bi = bk.findIndex((k, i) => !usedB[i] && k === key);
      if (bi > -1) { usedB[bi] = true; pairs.push({ a: av, b: b[bi], label: this.arrayLabel(av, ai, null) }); }
      else restA.push({ v: av, i: ai });
    });
    let restB = b.map((bv, bi) => ({ v: bv, i: bi })).filter(x => !usedB[x.i]);
    const idKey = this.identityKey(restA.map(x => x.v), restB.map(x => x.v));
    if (idKey) {
      restA.forEach(x => {
        const hit = restB.find(y => !usedB[y.i] && String(y.v[idKey]) === String(x.v[idKey]));
        if (hit) { usedB[hit.i] = true; x.paired = true; pairs.push({ a: x.v, b: hit.v, label: this.arrayLabel(x.v, x.i, idKey) }); }
      });
    }
    restA = restA.filter(x => !x.paired);
    restB = restB.filter(x => !usedB[x.i]);

    const out = [];
    const n = Math.max(restA.length, restB.length);
    for (let k = 0; k < n; k++) {
      const x = restA[k], y = restB[k];
      const label = this.arrayLabel(x ? x.v : (y ? y.v : null), x ? x.i : (y ? y.i : k), idKey);
      out.push(...this.diffJson(x ? x.v : undefined, y ? y.v : undefined, path + label));
    }
    pairs.forEach(p => out.push(...this.diffJson(p.a, p.b, path + p.label)));
    return out;
  },

  arrayLabel(v, idx, idKey) {
    return idKey && isPlainObj(v) && v[idKey] !== undefined && v[idKey] !== null
      ? `[${idKey}=${String(v[idKey]).slice(0, 24)}]`
      : `[${idx}]`;
  },

  identityKey(listA, listB) {
    const all = [...listA, ...listB];
    if (!all.length || !all.every(isPlainObj)) return null;
    const uniqueIn = list => new Set(list.map(v => String(v))).size === list.length;
    return ['id', 'key', 'name', 'code', 'uid', 'sid'].find(k =>
      all.every(v => v[k] !== undefined && v[k] !== null) && uniqueIn(listA.map(v => v[k])) && uniqueIn(listB.map(v => v[k]))
    ) || null;
  },

  // 通用 LCS 序列对比：返回操作序列（same / del / ins，带各自下标），行对比与字符高亮共用
  diffSeq(at, bt) {
    const n = at.length, m = bt.length, w = m + 1;
    const ops = [];
    if (n && m && n * m <= 4000000) {
      const dp = new Int32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[i * w + j] = at[i] === bt[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < n && j < m) {
        if (at[i] === bt[j]) { ops.push({ t: 'same', i, j }); i++; j++; }
        else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push({ t: 'del', i }); i++; }
        else { ops.push({ t: 'ins', j }); j++; }
      }
      while (i < n) { ops.push({ t: 'del', i }); i++; }
      while (j < m) { ops.push({ t: 'ins', j }); j++; }
      return ops;
    }
    // 超长文本：退化为公共前缀 / 后缀对齐
    let p = 0;
    while (p < n && p < m && at[p] === bt[p]) { ops.push({ t: 'same', i: p, j: p }); p++; }
    let s = 0;
    while (s < n - p && s < m - p && at[n - 1 - s] === bt[m - 1 - s]) s++;
    for (let k = p; k < n - s; k++) ops.push({ t: 'del', i: k });
    for (let k = p; k < m - s; k++) ops.push({ t: 'ins', j: k });
    for (let k = 0; k < s; k++) ops.push({ t: 'same', i: n - s + k, j: m - s + k });
    return ops;
  },

  diffText(a, b) {
    const al = a.split(/\r?\n/), bl = b.split(/\r?\n/);
    // 单行长文本（如压缩成一行的 JSON）无法按行对比，作为整体一行做字符级高亮
    if ((al.length === 1 || !a.trim()) && (bl.length === 1 || !b.trim())) {
      return a === b
        ? [{ type: 'same', path: '全文', a, b }]
        : [{ type: 'modified', path: '全文', a, b }];
    }
    const raw = this.diffSeq(al, bl).map(op => op.t === 'same'
      ? { type: 'same', la: op.i + 1, lb: op.j + 1, a: al[op.i], b: bl[op.j] }
      : op.t === 'del'
        ? { type: 'removed', la: op.i + 1, a: al[op.i], b: '' }
        : { type: 'added', lb: op.j + 1, a: '', b: bl[op.j] });
    // 相邻的「删几行 + 增几行」合并为「修改」，更接近真实改动
    const out = [];
    let k = 0;
    while (k < raw.length) {
      if (raw[k].type !== 'removed') { out.push(raw[k]); k++; continue; }
      let r = k;
      while (r < raw.length && raw[r].type === 'removed') r++;
      let e = r;
      while (e < raw.length && raw[e].type === 'added') e++;
      const rem = raw.slice(k, r), add = raw.slice(r, e);
      const n = Math.min(rem.length, add.length);
      for (let x = 0; x < n; x++) out.push({ type: 'modified', la: rem[x].la, lb: add[x].lb, a: rem[x].a, b: add[x].b });
      out.push(...rem.slice(n), ...add.slice(n));
      k = e;
    }
    return out.map(r => ({ ...r, path: `${r.la || '—'} / ${r.lb || '—'}` }));
  },

  // 修改行的字符级高亮：把两侧文本切成记号做 LCS，A 独有标红、B 独有标绿
  inlineHtml(a, b) {
    const at = a.match(/\w+|\s+|[^\w\s]/g) || [];
    const bt = b.match(/\w+|\s+|[^\w\s]/g) || [];
    if (!at.length || !bt.length || at.length * bt.length > 1000000) {
      return { a: `<mark class="${DIFF_MARK_A}">${escapeHtml(a)}</mark>`, b: `<mark class="${DIFF_MARK_B}">${escapeHtml(b)}</mark>` };
    }
    let ah = '', bh = '';
    this.diffSeq(at, bt).forEach(op => {
      if (op.t === 'same') { const t = escapeHtml(at[op.i]); ah += t; bh += t; }
      else if (op.t === 'del') ah += `<mark class="${DIFF_MARK_A}">${escapeHtml(at[op.i])}</mark>`;
      else bh += `<mark class="${DIFF_MARK_B}">${escapeHtml(bt[op.j])}</mark>`;
    });
    return { a: ah, b: bh };
  },

  render(rows, mode) {
    const counts = { added: 0, removed: 0, modified: 0 };
    rows.forEach(r => { if (counts[r.type] !== undefined) counts[r.type]++; });
    const total = counts.added + counts.removed + counts.modified;
    const sep = '<span class="text-slate-300 dark:text-slate-600 mx-1">·</span>';
    document.getElementById('diff-summary').innerHTML = (total
      ? `<span class="font-semibold text-emerald-600 dark:text-emerald-400">新增 ${counts.added}</span>${sep}<span class="font-semibold text-red-600 dark:text-red-400">删除 ${counts.removed}</span>${sep}<span class="font-semibold text-amber-600 dark:text-amber-400">修改 ${counts.modified}</span>`
      : '<span class="font-semibold text-emerald-500">✓ 两侧内容完全一致</span>') + `<span class="ml-2 text-slate-400 font-normal">${mode}</span>`;

    const el = document.getElementById('diff-result');
    if (!rows.length) {
      el.innerHTML = '<div class="text-slate-400 text-xs font-sans py-10 text-center">两侧内容均为空</div>';
      return;
    }

    // 「仅看差异」时隐藏相同行，用一条省略标记代替
    const shown = [];
    let hidden = 0;
    rows.forEach(r => {
      if (this.onlyDiff && r.type === 'same') { hidden++; return; }
      if (hidden) { shown.push({ type: 'skip', n: hidden }); hidden = 0; }
      shown.push(r);
    });
    if (hidden) shown.push({ type: 'skip', n: hidden });

    const colLabelA = this.sideMeta.a
      ? `A · ${this.sideMeta.a.fileName} (${this.sideMeta.a.versionLabel}${this.sideMeta.a.dirty ? '*' : ''})`
      : 'A 原始';
    const colLabelB = this.sideMeta.b
      ? `B · ${this.sideMeta.b.fileName} (${this.sideMeta.b.versionLabel}${this.sideMeta.b.dirty ? '*' : ''})`
      : 'B 最新';

    const cols = 'grid grid-cols-[72px_minmax(120px,0.9fr)_minmax(0,1.25fr)_minmax(0,1.25fr)]';
    const label = { added: '新增', removed: '删除', modified: '修改', same: '相同' };
    const pill = {
      added: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
      removed: 'bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300',
      modified: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
      same: 'bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500'
    };
    const bg = {
      added: 'bg-emerald-50/70 dark:bg-emerald-500/10',
      removed: 'bg-red-50/70 dark:bg-red-500/10',
      modified: 'bg-amber-50/70 dark:bg-amber-500/10',
      same: ''
    };
    let html = `<div class="min-w-[640px]"><div class="${cols} sticky top-0 z-10 bg-slate-50/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200/80 dark:border-slate-800 px-3 py-2 text-[11px] font-sans font-semibold text-slate-500 dark:text-slate-400"><span>类型</span><span>字段路径 / 行号</span><span class="truncate" title="${escapeHtml(colLabelA)}">${escapeHtml(colLabelA)}</span><span class="truncate" title="${escapeHtml(colLabelB)}">${escapeHtml(colLabelB)}</span></div>`;
    shown.slice(0, this.MAX_RENDER).forEach(r => {
      if (r.type === 'skip') {
        html += `<div class="px-3 py-1 text-center text-[11px] font-sans text-slate-400 bg-slate-100/60 dark:bg-slate-800/50 border-y border-dashed border-slate-200 dark:border-slate-800">… 省略 ${r.n} 行相同内容 …</div>`;
        return;
      }
      let aHtml = escapeHtml(this.clip(r.a)), bHtml = escapeHtml(this.clip(r.b));
      if (r.type === 'modified') {
        const inl = this.inlineHtml(this.clip(r.a), this.clip(r.b));
        aHtml = inl.a;
        bHtml = inl.b;
      }
      const titleA = ` title="${escapeHtml(String(r.a).slice(0, 3000))}"`;
      const titleB = ` title="${escapeHtml(String(r.b).slice(0, 3000))}"`;
      html += `<div class="${cols} ${bg[r.type]} border-b border-slate-100 dark:border-slate-800/60 ${r.type === 'same' ? 'text-slate-500 dark:text-slate-400' : ''}">
        <div class="px-3 py-1.5 font-sans"><span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold ${pill[r.type]}">${label[r.type]}</span></div>
        <div class="px-3 py-1.5 text-sky-600 dark:text-sky-400 break-all">${escapeHtml(r.path)}</div>
        <div class="px-3 py-1.5 break-all whitespace-pre-wrap ${r.type === 'removed' ? 'text-red-600 dark:text-red-400' : ''}"${titleA}>${aHtml}</div>
        <div class="px-3 py-1.5 break-all whitespace-pre-wrap ${r.type === 'added' ? 'text-emerald-600 dark:text-emerald-400' : ''}"${titleB}>${bHtml}</div>
      </div>`;
    });
    if (shown.length > this.MAX_RENDER) {
      html += `<div class="px-3 py-2 text-[11px] font-sans text-amber-600 dark:text-amber-400">差异过多，仅显示前 ${this.MAX_RENDER} 行；可开启「仅看差异」缩小范围</div>`;
    }
    el.innerHTML = html + '</div>';
  },

  copyResult() {
    const label = { added: '新增', removed: '删除', modified: '修改' };
    const lines = this.rows.filter(r => label[r.type]).map(r => `[${label[r.type]}] ${r.path}\n    A: ${r.a}\n    B: ${r.b}`);
    if (!lines.length) {
      showToast(this.rows.length ? '两侧内容完全一致，没有差异' : '没有可复制的对比结果', 'info');
      return;
    }
    copyTextSafe(lines.join('\n'), `已复制 ${lines.length} 处差异`);
  }
};
