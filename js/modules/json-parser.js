// =========================================================================
// 模块 1 实现：独立 JSON 解析器 (JsonModule)
// =========================================================================
const JsonModule = {
  parsedData: null,
  searchKeyword: '',

  init() {
    this.loadSample(true);
  },

  loadSample(silent = false) {
    const sample = {
      project: 'DevStudio Hub',
      architecture: 'Plugin-Based Modular Workbench',
      version: '3.0.0',
      activeModules: ['json-parser', 'yaml-parser', 'curl-client'],
      metrics: {
        startupMs: 14,
        memorySafe: true,
        deprecatedFeature: null
      },
      endpoints: [
        { method: 'GET', path: '/api/v1/users', authRequired: true },
        { method: 'POST', path: '/api/v1/orders', authRequired: true }
      ]
    };
    document.getElementById('json-input-editor').value = JSON.stringify(sample, null, 2);
    this.onInput();
    if (!silent) showToast('已加载 JSON 示例数据', 'info');
  },

  onInput() {
    const raw = document.getElementById('json-input-editor').value;
    document.getElementById('json-char-count').textContent = `${raw.length} 字符`;
    const statusEl = document.getElementById('json-status-indicator');
    const treeEl = document.getElementById('json-tree-container');

    if (!raw.trim()) {
      this.parsedData = null;
      statusEl.className = 'flex items-center gap-1.5 text-slate-400 font-medium truncate';
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-slate-400 shrink-0"></span><span>等待输入 JSON 数据</span>`;
      treeEl.innerHTML = `<div class="text-slate-400 text-xs font-sans py-10 text-center">左侧输入或拖入 JSON 文件后，此处将实时渲染可折叠树形结构</div>`;
      return;
    }

    try {
      const obj = JSON.parse(raw);
      this.parsedData = obj;
      statusEl.className = 'flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium truncate';
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span><span>JSON 语法有效</span>`;
      this.renderTree();
    } catch (err) {
      this.parsedData = null;
      // 提取位置信息计算近似行号
      let lineInfo = '';
      const posMatch = err.message.match(/position (\d+)/);
      if (posMatch) {
        const pos = parseInt(posMatch[1], 10);
        const lineNum = raw.slice(0, pos).split('\n').length;
        lineInfo = ` (第 ${lineNum} 行附近)`;
      }
      statusEl.className = 'flex items-center gap-1.5 text-red-500 font-medium truncate';
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-red-500 shrink-0"></span><span title="${escapeHtml(err.message)}">语法错误${lineInfo}: ${escapeHtml(err.message)}</span>`;
    }
  },

  renderTree() {
    const treeEl = document.getElementById('json-tree-container');
    if (this.parsedData === null && document.getElementById('json-input-editor').value.trim() !== 'null') {
      return;
    }
    treeEl.innerHTML = renderInteractiveJsonTree(this.parsedData, {
      searchKeyword: this.searchKeyword,
      enablePathCopy: true
    });

    const matchEl = document.getElementById('json-search-match-count');
    if (this.searchKeyword.trim()) {
      const marks = treeEl.querySelectorAll('mark').length;
      matchEl.textContent = `匹配 ${marks} 处`;
    } else {
      matchEl.textContent = '';
    }
  },

  onSearch(kw) {
    this.searchKeyword = kw;
    this.renderTree();
  },

  format() {
    const editor = document.getElementById('json-input-editor');
    try {
      const obj = JSON.parse(editor.value);
      editor.value = JSON.stringify(obj, null, 2);
      this.onInput();
      showToast('JSON 格式化美化完成', 'success');
    } catch (e) {
      showToast('JSON 语法有误，无法格式化', 'error');
    }
  },

  minify() {
    const editor = document.getElementById('json-input-editor');
    try {
      const obj = JSON.parse(editor.value);
      editor.value = JSON.stringify(obj);
      this.onInput();
      showToast('已压缩为单行 JSON', 'info');
    } catch (e) {
      showToast('JSON 语法有误，无法压缩', 'error');
    }
  },

  escapeStr() {
    const editor = document.getElementById('json-input-editor');
    if (!editor.value.trim()) return;
    editor.value = JSON.stringify(editor.value);
    this.onInput();
    showToast('已转换为转义字符串', 'info');
  },

  unescapeStr() {
    const editor = document.getElementById('json-input-editor');
    const val = editor.value.trim();
    if (!val) return;
    try {
      const unescaped = JSON.parse(val);
      if (typeof unescaped === 'string') {
        editor.value = unescaped;
        this.onInput();
        showToast('已去除字符串转义', 'success');
      } else {
        showToast('当前内容不是转义字符串', 'warning');
      }
    } catch (e) {
      showToast('去转义失败：请确保外层由双引号包裹', 'error');
    }
  },

  clear() {
    document.getElementById('json-input-editor').value = '';
    this.onInput();
  },

  toggleAllNodes(collapse) {
    document.querySelectorAll('#json-tree-container .tree-toggle').forEach(btn => {
      const isCollapsed = btn.classList.contains('collapsed');
      if (collapse && !isCollapsed) toggleTreeNode(btn);
      if (!collapse && isCollapsed) toggleTreeNode(btn);
    });
  },

  copyFormatted() {
    if (this.parsedData === null) {
      showToast('没有有效的 JSON 可复制', 'warning');
      return;
    }
    copyTextSafe(JSON.stringify(this.parsedData, null, 2), '已复制格式化 JSON');
  },

  handleFileUpload(e) {
    const file = e.target.files[0];
    if (file) this.readFile(file);
    e.target.value = '';
  },

  handleDrop(e) {
    e.preventDefault();
    e.currentTarget.classList.remove('ring-2', 'ring-blue-500/50');
    const file = e.dataTransfer.files[0];
    if (file) this.readFile(file);
  },

  readFile(file) {
    const reader = new FileReader();
    reader.onload = (ev) => {
      document.getElementById('json-input-editor').value = ev.target.result;
      this.onInput();
      showToast(`已导入文件：${file.name}`, 'success');
    };
    reader.readAsText(file);
  }
};
