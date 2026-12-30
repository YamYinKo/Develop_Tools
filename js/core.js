// =========================================================================
// 核心架构：插件化工具注册中心 (TOOL_REGISTRY)
// 后续扩展任何新工具，只需在此数组中注册配置，并添加对应 id="view-xxx" 容器即可
// =========================================================================
const TOOL_REGISTRY = [
  {
    id: 'json-parser',
    name: 'JSON 解析器',
    category: '数据解析',
    desc: '实时校验、格式化美化、转义压缩与树形节点检视',
    accentColor: 'text-blue-500',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />',
    initialized: false,
    onInit: () => JsonModule.init()
  },
  {
    id: 'yaml-parser',
    name: 'YAML 解析器',
    category: '数据解析',
    desc: 'YAML 语法校验（精准行号提示）与 JSON 实时双向互转',
    accentColor: 'text-emerald-500',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h7" />',
    initialized: false,
    onInit: () => YamlModule.init()
  },
  {
    id: 'curl-client',
    name: 'cURL 接口调试',
    category: '接口调试',
    desc: '粘贴 cURL 自动拆解参数、在线发送请求与响应树形分析',
    accentColor: 'text-orange-500',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />',
    initialized: false,
    onInit: () => CurlModule.init()
  },
  {
    id: 'diff',
    name: 'Diff 对比器',
    category: '对比与转换',
    desc: 'JSON / 文本智能对比与多版本文件存档：按版本保存、回溯对比，自动忽略字段顺序',
    accentColor: 'text-rose-500',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4M16 17H4m0 0l4-4m-4 4l4 4" />',
    initialized: false,
    onInit: () => DiffModule.init(),
    onShow: () => DiffModule.onShow()
  },
  {
    id: 'timestamp',
    name: '时间戳转换',
    category: '对比与转换',
    desc: '实时 Unix 秒 / 毫秒时间戳，与日期时间双向互转，支持时区切换',
    accentColor: 'text-sky-500',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />',
    initialized: false,
    onInit: () => TimestampModule.init()
  },
  {
    id: 'codec',
    name: '编解码全家桶',
    category: '编解码',
    desc: 'Base64（含图片预览）、URL Encode / Decode、Unicode 中文转义',
    accentColor: 'text-violet-500',
    iconSvg: '<path stroke-linecap="round" stroke-linejoin="round" d="M9 4l-4 7h6l-4 7M17 20V8m0 0l-3 3m3-3l3 3" />',
    initialized: false,
    onInit: () => CodecModule.init()
  }
];

let activeToolId = 'json-parser';

// =========================================================================
// 工作台骨架控制器 (侧边栏渲染、模块路由切换、主题与通用工具)
// =========================================================================
function renderSidebarMenu() {
  const container = document.getElementById('sidebar-nav-container');
  // 按 category 分组
  const groups = {};
  TOOL_REGISTRY.forEach(tool => {
    if (!groups[tool.category]) groups[tool.category] = [];
    groups[tool.category].push(tool);
  });

  let html = '';
  Object.keys(groups).forEach(cat => {
    html += `
      <div class="space-y-1">
        <div class="sidebar-category-title px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
          ${escapeHtml(cat)}
        </div>
        <div class="space-y-1">
          ${groups[cat].map(tool => {
            const isActive = tool.id === activeToolId;
            const activeClasses = isActive
              ? 'bg-slate-900 text-white dark:bg-slate-800 dark:text-white shadow-xs font-semibold'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white font-medium';
            return `
              <button
                onclick="switchToolModule('${tool.id}')"
                data-tooltip="${escapeHtml(tool.name)}"
                class="sidebar-nav-item relative w-full h-9 px-2.5 rounded-xl flex items-center gap-2.5 text-xs transition-all cursor-pointer ${activeClasses}"
              >
                <svg class="w-4 h-4 shrink-0 ${tool.accentColor}" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                  ${tool.iconSvg}
                </svg>
                <span class="sidebar-text truncate">${escapeHtml(tool.name)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

function switchToolModule(toolId) {
  const targetTool = TOOL_REGISTRY.find(t => t.id === toolId);
  if (!targetTool) return;

  activeToolId = toolId;

  // 1. 切换右侧独立视图容器显示/隐藏（保持原有 DOM 状态不销毁）
  document.querySelectorAll('.tool-view').forEach(el => {
    el.classList.add('hidden');
  });
  const activeSection = document.getElementById(`view-${toolId}`);
  if (activeSection) {
    activeSection.classList.remove('hidden');
  }

  // 2. 懒加载初始化目标模块
  if (!targetTool.initialized && typeof targetTool.onInit === 'function') {
    targetTool.onInit();
    targetTool.initialized = true;
  }
  // 模块每次被切换到时的回调（如刷新依赖其它模块的数据）
  if (typeof targetTool.onShow === 'function') targetTool.onShow();

  // 3. 更新顶部面包屑信息
  document.getElementById('header-category-badge').textContent = targetTool.category;
  document.getElementById('header-module-title').textContent = targetTool.name;
  document.getElementById('header-module-desc').textContent = `— ${targetTool.desc}`;

  // 4. 刷新侧边栏高亮状态
  renderSidebarMenu();
}

function toggleSidebar() {
  const sidebar = document.getElementById('app-sidebar');
  const icon = document.getElementById('sidebar-collapse-icon');
  const isCollapsed = sidebar.classList.toggle('is-collapsed');
  icon.style.transform = isCollapsed ? 'rotate(180deg)' : 'rotate(0deg)';
}

function toggleTheme() {
  const html = document.documentElement;
  const isDark = html.classList.toggle('dark');
  document.getElementById('theme-icon-sun').classList.toggle('hidden', !isDark);
  document.getElementById('theme-icon-moon').classList.toggle('hidden', isDark);
  document.getElementById('theme-label-text').textContent = isDark ? '切换浅色模式' : '切换深色模式';
}

function openExtendGuideModal() {
  document.getElementById('extend-guide-modal').classList.remove('hidden');
}
function closeExtendGuideModal() {
  document.getElementById('extend-guide-modal').classList.add('hidden');
}
function copyExtendTemplate() {
  const code = document.getElementById('extend-template-code').textContent;
  copyTextSafe(code, '已复制新工具注册模板代码');
}

function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  const bgMap = {
    success: 'bg-emerald-600 text-white',
    error: 'bg-red-600 text-white',
    warning: 'bg-amber-600 text-white',
    info: 'bg-slate-800 text-white border border-slate-700'
  };
  el.className = `px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl ${bgMap[type] || bgMap.info} animate-pop`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 200);
  }, 2300);
}

function copyTextSafe(text, toastMsg = '已复制到剪贴板') {
  const helper = document.getElementById('clipboard-helper');
  helper.value = text;
  helper.select();
  try {
    document.execCommand('copy');
    showToast(toastMsg, 'success');
  } catch (e) {
    showToast('复制失败，请手动复制', 'error');
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// =========================================================================
// 通用组件：支持搜索高亮与 JSONPath 点击复制的递归树形渲染器
// =========================================================================
function renderInteractiveJsonTree(value, options = {}) {
  const {
    keyName = null,
    path = '$',
    isLast = true,
    searchKeyword = '',
    enablePathCopy = true
  } = options;

  const kw = searchKeyword.trim().toLowerCase();
  const comma = isLast ? '' : '<span class="text-slate-400">,</span>';

  // 关键词高亮辅助
  const highlightText = (rawStr) => {
    const safe = escapeHtml(rawStr);
    if (!kw) return safe;
    const idx = rawStr.toLowerCase().indexOf(kw);
    if (idx === -1) return safe;
    const before = escapeHtml(rawStr.slice(0, idx));
    const match = escapeHtml(rawStr.slice(idx, idx + kw.length));
    const after = escapeHtml(rawStr.slice(idx + kw.length));
    return `${before}<mark class="bg-amber-400/40 text-amber-200 dark:text-amber-200 text-slate-900 rounded px-0.5">${match}</mark>${after}`;
  };

  const keyHtml = keyName !== null
    ? `<span ${enablePathCopy ? `onclick="copyTextSafe('${escapeHtml(path)}', '已复制路径: ${escapeHtml(path)}')" title="点击复制 JSONPath: ${escapeHtml(path)}"` : ''} class="text-sky-600 dark:text-sky-400 font-medium ${enablePathCopy ? 'cursor-pointer hover:underline' : ''}">"${highlightText(String(keyName))}"</span><span class="text-slate-500 mr-1.5">:</span>`
    : '';

  // 原始类型渲染
  if (value === null) {
    return `<div class="leading-6">${keyHtml}<span ${enablePathCopy ? `onclick="copyTextSafe('null', '已复制值: null')"` : ''} class="text-rose-500 font-semibold cursor-pointer">null</span>${comma}</div>`;
  }
  const type = typeof value;
  if (type === 'boolean') {
    return `<div class="leading-6">${keyHtml}<span ${enablePathCopy ? `onclick="copyTextSafe('${value}', '已复制值: ${value}')"` : ''} class="text-purple-600 dark:text-purple-400 font-semibold cursor-pointer">${value}</span>${comma}</div>`;
  }
  if (type === 'number') {
    return `<div class="leading-6">${keyHtml}<span ${enablePathCopy ? `onclick="copyTextSafe('${value}', '已复制值: ${value}')"` : ''} class="text-amber-600 dark:text-amber-400 font-medium cursor-pointer">${highlightText(String(value))}</span>${comma}</div>`;
  }
  if (type === 'string') {
    const safeCopyVal = escapeHtml(value).replace(/'/g, "\\'");
    return `<div class="leading-6">${keyHtml}<span ${enablePathCopy ? `onclick="copyTextSafe('${safeCopyVal}', '已复制字符串值')" title="点击复制值"` : ''} class="text-emerald-600 dark:text-emerald-400 cursor-pointer hover:underline">"${highlightText(value)}"</span>${comma}</div>`;
  }

  // 复合类型（Array / Object）
  const isArray = Array.isArray(value);
  const entries = isArray ? value : Object.keys(value);
  const openB = isArray ? '[' : '{';
  const closeB = isArray ? ']' : '}';

  if (entries.length === 0) {
    return `<div class="leading-6">${keyHtml}<span class="text-slate-500">${openB}${closeB}</span>${comma}</div>`;
  }

  const countBadge = isArray ? `${entries.length} items` : `${entries.length} keys`;
  let childrenHtml = '';

  if (isArray) {
    entries.forEach((item, idx) => {
      childrenHtml += renderInteractiveJsonTree(item, {
        keyName: null,
        path: `${path}[${idx}]`,
        isLast: idx === entries.length - 1,
        searchKeyword,
        enablePathCopy
      });
    });
  } else {
    entries.forEach((k, idx) => {
      const nextPath = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? `${path}.${k}` : `${path}["${k}"]`;
      childrenHtml += renderInteractiveJsonTree(value[k], {
        keyName: k,
        path: nextPath,
        isLast: idx === entries.length - 1,
        searchKeyword,
        enablePathCopy
      });
    });
  }

  return `
    <div class="tree-node leading-6">
      <div class="flex items-center">
        <span class="tree-toggle text-slate-400 mr-1 -ml-4" onclick="toggleTreeNode(this)" title="折叠/展开">
          <svg class="w-3 h-3" viewBox="0 0 12 12" fill="none">
            <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
        ${keyHtml}
        <span class="text-slate-500 font-semibold">${openB}</span>
        <span class="tree-collapsed-badge hidden mx-1.5 px-1.5 py-0.2 rounded text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-400">${countBadge}</span>
        <span class="tree-collapsed-close hidden text-slate-500 font-semibold">${closeB}${comma}</span>
      </div>
      <div class="tree-children pl-5 border-l border-slate-200/80 dark:border-slate-800 ml-1">
        ${childrenHtml}
      </div>
      <div class="tree-expanded-close text-slate-500 font-semibold">${closeB}${comma}</div>
    </div>
  `;
}

function toggleTreeNode(btn) {
  const node = btn.closest('.tree-node');
  const isCollapsed = btn.classList.toggle('collapsed');
  node.querySelector('.tree-children').classList.toggle('hidden', isCollapsed);
  node.querySelector('.tree-expanded-close').classList.toggle('hidden', isCollapsed);
  node.querySelector('.tree-collapsed-badge').classList.toggle('hidden', !isCollapsed);
  node.querySelector('.tree-collapsed-close').classList.toggle('hidden', !isCollapsed);
}

// 通用：可点击复制的结果行（点击整行复制右侧的值）
function copyRow(label, value, extraClass = '') {
  return `<div onclick="copyTextSafe(${escapeHtml(JSON.stringify(String(value)))}, '已复制：${label}')" title="点击复制" class="flex items-center gap-3 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800/70 cursor-pointer transition-colors group">
    <span class="w-[4.5rem] shrink-0 text-[11px] text-slate-400 font-sans">${label}</span>
    <span class="min-w-0 flex-1 break-all font-mono text-xs text-slate-800 dark:text-slate-100 ${extraClass}">${escapeHtml(String(value))}</span>
    <svg class="w-3 h-3 shrink-0 text-slate-300 dark:text-slate-600 group-hover:text-orange-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
  </div>`;
}

// =========================================================================
// IDEA 风格面板拖拽缩放控制器 (SplitPaneManager)
// 支持比例模式（左右 / 上下双栏）与像素宽度模式（左右侧边面板），自动持久化到 localStorage
// =========================================================================
const SplitPaneManager = {
  STORAGE_KEY: 'devstudio_layout_sizes_v1',
  sizes: {},

  init() {
    this.loadSizes();
    document.querySelectorAll('[data-split-key]').forEach(handle => {
      this.bindHandle(handle);
      this.applySaved(handle);
    });
  },

  loadSizes() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.STORAGE_KEY) || '{}');
      this.sizes = raw && typeof raw === 'object' ? raw : {};
    } catch (_) {
      this.sizes = {};
    }
  },

  saveSizes() {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.sizes));
    } catch (_) {}
  },

  getConfig(handle) {
    return {
      key: handle.dataset.splitKey,
      axis: handle.dataset.splitAxis || 'x',           // 'x' 左右 | 'y' 上下
      mode: handle.dataset.splitMode || 'ratio',       // 'ratio' 百分比比例 | 'px' 固定像素宽
      side: handle.dataset.splitSide || 'left',        // mode='px' 时：'left' 调前一个 | 'right' 调后一个
      min: Number(handle.dataset.splitMin) || (handle.dataset.splitMode === 'px' ? 200 : 18),
      max: Number(handle.dataset.splitMax) || (handle.dataset.splitMode === 'px' ? 620 : 82),
      def: Number(handle.dataset.splitDefault) || (handle.dataset.splitMode === 'px' ? 300 : 50)
    };
  },

  applyValue(handle, val) {
    const cfg = this.getConfig(handle);
    const prev = handle.previousElementSibling;
    const next = handle.nextElementSibling;
    if (!prev || !next) return;

    if (cfg.mode === 'px') {
      const target = cfg.side === 'right' ? next : prev;
      const px = Math.round(Math.max(cfg.min, Math.min(cfg.max, val)));
      if (target.id === 'app-sidebar') {
        target.style.setProperty('--sidebar-width', `${px}px`);
      } else {
        target.style.width = `${px}px`;
      }
      return;
    }

    // ratio 模式：使用 flex-grow 权重，窗口缩放时自动等比自适应
    const pct = Math.max(cfg.min, Math.min(cfg.max, val));
    prev.style.flex = `${pct} 1 0%`;
    next.style.flex = `${100 - pct} 1 0%`;
  },

  applySaved(handle) {
    const cfg = this.getConfig(handle);
    const saved = this.sizes[cfg.key];
    this.applyValue(handle, typeof saved === 'number' && Number.isFinite(saved) ? saved : cfg.def);
  },

  bindHandle(handle) {
    const cfg = this.getConfig(handle);

    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const prev = handle.previousElementSibling;
      const next = handle.nextElementSibling;
      if (!prev || !next) return;
      if (cfg.mode === 'px' && cfg.side === 'left' && prev.classList.contains('is-collapsed')) return;

      e.preventDefault();
      handle.classList.add('is-active');
      document.body.classList.add('is-resizing', cfg.axis === 'y' ? 'is-resizing-y' : 'is-resizing-x');

      const parent = handle.parentElement;
      const parentRect = parent.getBoundingClientRect();
      const handleRect = handle.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const startPrevW = prev.getBoundingClientRect().width;
      const startNextW = next.getBoundingClientRect().width;
      let latestVal = this.sizes[cfg.key] ?? cfg.def;

      const onMove = ev => {
        if (cfg.mode === 'px') {
          const dx = ev.clientX - startX;
          if (cfg.side === 'right') {
            const maxAllowed = Math.min(cfg.max, Math.max(cfg.min, parentRect.width - 360));
            latestVal = Math.max(cfg.min, Math.min(maxAllowed, startNextW - dx));
          } else {
            const maxAllowed = Math.min(cfg.max, Math.max(cfg.min, parentRect.width - 420));
            latestVal = Math.max(cfg.min, Math.min(maxAllowed, startPrevW + dx));
          }
          this.applyValue(handle, latestVal);
          return;
        }

        if (cfg.axis === 'y') {
          const usableH = Math.max(1, parentRect.height - handleRect.height);
          const pos = ev.clientY - parentRect.top - handleRect.height / 2;
          latestVal = Math.max(cfg.min, Math.min(cfg.max, (pos / usableH) * 100));
        } else {
          const usableW = Math.max(1, parentRect.width - handleRect.width);
          const pos = ev.clientX - parentRect.left - handleRect.width / 2;
          latestVal = Math.max(cfg.min, Math.min(cfg.max, (pos / usableW) * 100));
        }
        this.applyValue(handle, latestVal);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        handle.classList.remove('is-active');
        document.body.classList.remove('is-resizing', 'is-resizing-x', 'is-resizing-y');
        this.sizes[cfg.key] = Math.round(latestVal * 10) / 10;
        this.saveSizes();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    // 双击分割条恢复默认比例 / 宽度
    handle.addEventListener('dblclick', () => {
      delete this.sizes[cfg.key];
      this.saveSizes();
      this.applyValue(handle, cfg.def);
      showToast('已恢复默认面板尺寸', 'info');
    });
  }
};
