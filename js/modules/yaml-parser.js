// =========================================================================
// 模块 2 实现：独立 YAML 解析器 (YamlModule)
// =========================================================================
const YamlModule = {
  parsedData: null,
  outputMode: 'pretty-json', // 'pretty-json' | 'minify-json' | 'tree'

  init() {
    this.loadSample(true);
  },

  loadSample(silent = false) {
    const sampleYaml = `# Kubernetes Deployment 配置示例
apiVersion: apps/v1
kind: Deployment
metadata:
  name: order-service-api
  namespace: production
  labels:
    app: order-service
    tier: backend
spec:
  replicas: 3
  selector:
    matchLabels:
      app: order-service
  template:
    spec:
      containers:
        - name: order-core
          image: registry.example.com/order-service:v1.9.2
          ports:
            - containerPort: 8080
          env:
            - name: DB_POOL_SIZE
              value: 32
            - name: ENABLE_SWAGGER
              value: false`;
    document.getElementById('yaml-input-editor').value = sampleYaml;
    this.onInput();
    if (!silent) showToast('已加载 Kubernetes YAML 示例', 'info');
  },

  onInput() {
    const raw = document.getElementById('yaml-input-editor').value;
    const lines = raw ? raw.split('\n').length : 0;
    document.getElementById('yaml-line-count').textContent = `${lines} 行`;
    const statusEl = document.getElementById('yaml-status-indicator');

    if (!raw.trim()) {
      this.parsedData = null;
      statusEl.className = 'flex items-center gap-1.5 text-slate-400 font-medium truncate';
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-slate-400 shrink-0"></span><span>等待输入 YAML 配置</span>`;
      this.renderOutput();
      return;
    }

    try {
      if (typeof jsyaml === 'undefined') {
        throw new Error('js-yaml 解析库尚未加载完成');
      }
      const obj = jsyaml.load(raw);
      this.parsedData = obj;
      statusEl.className = 'flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium truncate';
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span><span>YAML 语法有效</span>`;
      this.renderOutput();
    } catch (err) {
      this.parsedData = null;
      const lineNum = err.mark && typeof err.mark.line === 'number' ? err.mark.line + 1 : null;
      const lineHint = lineNum ? `第 ${lineNum} 行` : '语法错误';
      const reason = err.reason || err.message;
      statusEl.className = 'flex items-center gap-1.5 text-red-500 font-medium truncate';
      statusEl.innerHTML = `<span class="w-2 h-2 rounded-full bg-red-500 shrink-0"></span><span title="${escapeHtml(err.message)}">[${lineHint}] ${escapeHtml(reason)}</span>`;
    }
  },

  setOutputMode(mode) {
    this.outputMode = mode;
    ['pretty-json', 'minify-json', 'tree'].forEach(m => {
      const btn = document.getElementById(`yaml-mode-${m}`);
      if (m === mode) {
        btn.className = 'px-2.5 py-1 rounded-md text-xs font-semibold bg-white dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 shadow-2xs transition-all cursor-pointer';
      } else {
        btn.className = 'px-2.5 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-all cursor-pointer';
      }
    });
    this.renderOutput();
  },

  renderOutput() {
    const textEl = document.getElementById('yaml-output-text');
    const treeEl = document.getElementById('yaml-output-tree');

    if (this.parsedData === null || this.parsedData === undefined) {
      textEl.classList.remove('hidden');
      treeEl.classList.add('hidden');
      textEl.innerHTML = `<span class="text-slate-400 font-sans text-xs">暂无有效的转换输出</span>`;
      return;
    }

    if (this.outputMode === 'tree') {
      textEl.classList.add('hidden');
      treeEl.classList.remove('hidden');
      treeEl.innerHTML = renderInteractiveJsonTree(this.parsedData, { enablePathCopy: true });
    } else {
      treeEl.classList.add('hidden');
      textEl.classList.remove('hidden');
      textEl.textContent = this.outputMode === 'minify-json'
        ? JSON.stringify(this.parsedData)
        : JSON.stringify(this.parsedData, null, 2);
    }
  },

  formatYaml() {
    const editor = document.getElementById('yaml-input-editor');
    try {
      const obj = jsyaml.load(editor.value);
      if (obj !== undefined && obj !== null) {
        editor.value = jsyaml.dump(obj, { indent: 2, lineWidth: -1 });
        this.onInput();
        showToast('YAML 已格式化重排', 'success');
      }
    } catch (e) {
      showToast('YAML 语法错误，无法重排', 'error');
    }
  },

  clear() {
    document.getElementById('yaml-input-editor').value = '';
    this.onInput();
  },

  copyOutput() {
    if (this.parsedData === null || this.parsedData === undefined) {
      showToast('没有可复制的转换结果', 'warning');
      return;
    }
    const out = this.outputMode === 'minify-json'
      ? JSON.stringify(this.parsedData)
      : JSON.stringify(this.parsedData, null, 2);
    copyTextSafe(out, '已复制转换后的 JSON');
  },

  downloadFile(ext) {
    if (this.parsedData === null || this.parsedData === undefined) {
      showToast('当前无有效配置可导出', 'warning');
      return;
    }
    const content = ext === 'json'
      ? JSON.stringify(this.parsedData, null, 2)
      : jsyaml.dump(this.parsedData, { indent: 2, lineWidth: -1 });
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `config-export.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 config-export.${ext}`, 'success');
  },

  sendToJsonParser() {
    if (this.parsedData === null || this.parsedData === undefined) {
      showToast('请先输入有效的 YAML 数据', 'warning');
      return;
    }
    const jsonStr = JSON.stringify(this.parsedData, null, 2);
    switchToolModule('json-parser');
    document.getElementById('json-input-editor').value = jsonStr;
    JsonModule.onInput();
    showToast('已将 YAML 转换结果发送至 JSON 解析器', 'success');
  },

  handleFileUpload(e) {
    const file = e.target.files[0];
    if (file) this.readFile(file);
    e.target.value = '';
  },

  handleDrop(e) {
    e.preventDefault();
    e.currentTarget.classList.remove('ring-2', 'ring-emerald-500/50');
    const file = e.dataTransfer.files[0];
    if (file) this.readFile(file);
  },

  readFile(file) {
    const reader = new FileReader();
    reader.onload = (ev) => {
      document.getElementById('yaml-input-editor').value = ev.target.result;
      this.onInput();
      showToast(`已导入 YAML 文件：${file.name}`, 'success');
    };
    reader.readAsText(file);
  }
};
