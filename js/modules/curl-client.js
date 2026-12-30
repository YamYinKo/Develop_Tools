// =========================================================================
// 模块 3 实现：独立 cURL 接口调试台 (CurlModule)
// =========================================================================
const CurlModule = {
  method: 'POST',
  reqTab: 'params',
  resTab: 'pretty',
  params: [],
  headers: [
    { enabled: true, key: 'Content-Type', value: 'application/json' },
    { enabled: true, key: 'Accept', value: 'application/json' }
  ],
  lastResponseJson: null,
  lastResponseRaw: '',

  // 是否经由本地服务代理转发请求（server.mjs 启用时自动开启，绕过浏览器 CORS 限制）
  useProxy: false,
  proxyReady: null,

  // 浏览器 fetch 禁止携带的受限头（Cookie / Referer / User-Agent / Origin 等，写了也会被浏览器静默丢弃）。
  // 代理模式下自动改用 X-Devstudio-Fw- 前缀传输，由本地服务还原为真实请求头发给目标接口
  FORBIDDEN_HEADERS: new Set([
    'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method',
    'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive',
    'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via',
    'user-agent', 'proxy-authorization', 'proxy-authenticate', 'proxy-connection'
  ]),

  // —— 请求历史：localStorage 本地持久化，防止记录丢失 ——
  HISTORY_KEY: 'devstudio_curl_history_v1',
  HISTORY_MAX: 100,
  // 每条历史保存的响应体上限（字符），供「Diff 对比器」从历史载入使用
  SNIPPET_MAX: 12000,
  history: [],
  historyLoaded: false,

  // —— 请求分组：像 Apifox 的目录一样按组管理历史请求 ——
  DEFAULT_GROUP: '未分组',
  GROUPS_KEY: 'devstudio_curl_groups_v1',
  GROUP_ACTIVE_KEY: 'devstudio_curl_active_group_v1',
  // 已删除记录的 id 标记（多标签页同步用，防止被旧标签页写回）
  TOMB_KEY: 'devstudio_curl_history_tomb_v1',
  tomb: null,
  groups: ['未分组'],
  activeGroup: '__all__',
  collapsedGroups: [],

  METHOD_COLORS: {
    GET: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400',
    POST: 'bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400',
    PUT: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400',
    PATCH: 'bg-purple-50 text-purple-600 dark:bg-purple-500/15 dark:text-purple-400',
    DELETE: 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400'
  },

  init() {
    this.renderKv('params');
    this.renderKv('headers');
    this.loadHistory();
    this.loadGroups();
    this.updateHistoryBadge();
    this.renderHistoryList();
    this.detectProxy();
    // 其它标签页改动历史 / 分组时同步刷新本页，多开标签页也能保持一致
    window.addEventListener('storage', (e) => {
      if (e.key !== this.HISTORY_KEY && e.key !== this.GROUPS_KEY && e.key !== this.TOMB_KEY) return;
      const keepActive = this.activeGroup;
      this.loadHistory();
      this.loadGroups();
      if (keepActive === '__all__' || this.groups.includes(keepActive)) this.activeGroup = keepActive;
      this.updateHistoryBadge();
      this.renderHistoryList();
    });
    // 打开即还原最近一次请求（含当时保存的响应），无需重新发送
    if (this.history.length) {
      this.restoreHistoryItem(this.history[0].id, true);
    }
    document.addEventListener('click', (e) => {
      const wrap = document.getElementById('curl-method-wrapper');
      if (wrap && !wrap.contains(e.target)) {
        document.getElementById('curl-method-menu').classList.add('hidden');
      }
    });
  },

  toggleMethodMenu(e) {
    e.stopPropagation();
    document.getElementById('curl-method-menu').classList.toggle('hidden');
  },

  setMethod(m) {
    this.method = m.toUpperCase();
    const btn = document.getElementById('curl-method-btn');
    document.getElementById('curl-method-label').textContent = this.method;
    btn.className = `inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-bold tracking-wide cursor-pointer ${this.METHOD_COLORS[this.method] || this.METHOD_COLORS.GET}`;
    document.getElementById('curl-method-menu').classList.add('hidden');
  },

  switchReqTab(tab) {
    this.reqTab = tab;
    ['params', 'headers', 'body'].forEach(t => {
      const btn = document.getElementById(`curl-req-tab-${t}`);
      const panel = document.getElementById(`curl-req-panel-${t}`);
      if (t === tab) {
        btn.className = 'px-3 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 text-orange-600 dark:text-orange-400 shadow-2xs border border-slate-200/70 dark:border-slate-700 flex items-center gap-1.5 cursor-pointer';
        panel.classList.remove('hidden');
      } else {
        btn.className = 'px-3 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white flex items-center gap-1.5 cursor-pointer';
        panel.classList.add('hidden');
      }
    });

    const actEl = document.getElementById('curl-req-actions');
    if (tab === 'params') {
      actEl.innerHTML = `<button onclick="CurlModule.addKvRow('params')" class="px-2.5 py-1 rounded-lg text-xs font-medium text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-500/10 cursor-pointer">+ 添加参数</button>`;
    } else if (tab === 'headers') {
      actEl.innerHTML = `<button onclick="CurlModule.addKvRow('headers')" class="px-2.5 py-1 rounded-lg text-xs font-medium text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-500/10 cursor-pointer">+ 添加请求头</button>`;
    } else {
      actEl.innerHTML = `<button onclick="CurlModule.formatBody()" class="px-2.5 py-1 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 cursor-pointer">✨ 格式化 JSON Body</button>`;
    }
  },

  switchResTab(tab) {
    this.resTab = tab;
    ['pretty', 'raw', 'headers'].forEach(t => {
      const btn = document.getElementById(`curl-res-tab-${t}`);
      const panel = document.getElementById(`curl-res-panel-${t}`);
      if (t === tab) {
        btn.className = 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-2xs border border-slate-200/70 dark:border-slate-700 flex items-center gap-1 cursor-pointer';
        panel.classList.remove('hidden');
      } else {
        btn.className = 'px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white flex items-center gap-1 cursor-pointer';
        panel.classList.add('hidden');
      }
    });
  },

  renderKv(type) {
    const list = this[type];
    const container = document.getElementById(`curl-req-panel-${type}`);
    document.getElementById(`curl-${type}-badge`).textContent = list.filter(i => i.enabled && i.key).length;

    if (list.length === 0) {
      container.innerHTML = `<div class="text-center py-6 text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">暂无${type === 'params' ? '查询参数' : '请求头'}，点击右上角添加</div>`;
      return;
    }

    container.innerHTML = list.map((item, idx) => `
      <div class="flex items-center gap-2">
        <input type="checkbox" ${item.enabled ? 'checked' : ''} onchange="CurlModule.updateKv('${type}', ${idx}, 'enabled', this.checked)" class="rounded accent-orange-500 cursor-pointer" />
        <input type="text" value="${escapeHtml(item.key)}" placeholder="Key" oninput="CurlModule.updateKv('${type}', ${idx}, 'key', this.value)" class="w-2/5 h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs focus:outline-none focus:border-orange-500" />
        <input type="text" value="${escapeHtml(item.value)}" placeholder="Value" oninput="CurlModule.updateKv('${type}', ${idx}, 'value', this.value)" class="flex-1 h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs focus:outline-none focus:border-orange-500" />
        <button onclick="CurlModule.removeKv('${type}', ${idx})" class="p-1 text-slate-400 hover:text-red-500 cursor-pointer">✕</button>
      </div>
    `).join('');
  },

  addKvRow(type) {
    this[type].push({ enabled: true, key: '', value: '' });
    this.renderKv(type);
  },

  removeKv(type, idx) {
    this[type].splice(idx, 1);
    this.renderKv(type);
    if (type === 'params') this.syncParamsToUrl();
  },

  updateKv(type, idx, field, val) {
    this[type][idx][field] = val;
    document.getElementById(`curl-${type}-badge`).textContent = this[type].filter(i => i.enabled && i.key).length;
    if (type === 'params') this.syncParamsToUrl();
  },

  onUrlInput(val) {
    if (!/^curl\s+/i.test(val.trim())) {
      this.syncUrlToParams();
    }
  },

  onUrlPaste(e) {
    const pasted = (e.clipboardData || window.clipboardData).getData('text');
    if (pasted && /^curl\s+/i.test(pasted.trim())) {
      e.preventDefault();
      this.parseAndApplyCurl(pasted);
    }
  },

  syncUrlToParams() {
    const urlStr = document.getElementById('curl-url-input').value.trim();
    const qIdx = urlStr.indexOf('?');
    if (qIdx === -1) {
      this.params = [];
    } else {
      const sp = new URLSearchParams(urlStr.slice(qIdx + 1));
      const arr = [];
      sp.forEach((v, k) => arr.push({ enabled: true, key: k, value: v }));
      this.params = arr;
    }
    this.renderKv('params');
  },

  syncParamsToUrl() {
    const input = document.getElementById('curl-url-input');
    const base = input.value.trim().split('?')[0];
    const sp = new URLSearchParams();
    this.params.forEach(p => {
      if (p.enabled && p.key.trim()) sp.append(p.key.trim(), p.value);
    });
    const qs = sp.toString();
    input.value = qs ? `${base}?${qs}` : base;
  },

  formatBody() {
    const el = document.getElementById('curl-body-editor');
    try {
      el.value = JSON.stringify(JSON.parse(el.value), null, 2);
      showToast('JSON Body 已格式化', 'success');
    } catch (e) {
      showToast('Body 不是合法的 JSON 格式', 'error');
    }
  },

  // cURL 导入弹窗与解析
  openImportModal() {
    document.getElementById('curl-import-modal').classList.remove('hidden');
    document.getElementById('curl-modal-textarea').focus();
  },
  closeImportModal() {
    document.getElementById('curl-import-modal').classList.add('hidden');
  },
  fillSampleCurl() {
    document.getElementById('curl-modal-textarea').value = `curl -X POST 'https://jsonplaceholder.typicode.com/posts?source=devstudio' \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer demo_jwt_token_8899' \\
  -d '{
    "title": "通过 cURL 导入创建的接口请求",
    "priority": "P0",
    "userId": 42
  }'`;
  },
  confirmImport() {
    const raw = document.getElementById('curl-modal-textarea').value.trim();
    if (!raw) {
      showToast('请先粘贴 cURL 命令', 'warning');
      return;
    }
    if (this.parseAndApplyCurl(raw)) {
      this.closeImportModal();
    }
  },

  parseAndApplyCurl(curlStr) {
    try {
      const cleaned = curlStr.replace(/(?:\\|\^)\r?\n/g, ' ').trim();
      const tokens = [];
      let cur = '';
      let quote = null;

      for (let i = 0; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (quote) {
          if (quote === '"' && ch === '\\' && i + 1 < cleaned.length && '"\\$`'.includes(cleaned[i + 1])) {
            cur += cleaned[++i];
          } else if (ch === quote) {
            quote = null;
          } else {
            cur += ch;
          }
        } else {
          if (ch === '$' && cleaned[i + 1] === "'") {
            // bash ANSI-C 引号 $'...'
            i += 2;
            while (i < cleaned.length && cleaned[i] !== "'") {
              if (cleaned[i] === '\\' && i + 1 < cleaned.length) {
                const nxt = cleaned[++i];
                const escMap = { n: '\n', r: '\r', t: '\t', "'": "'", '\\': '\\' };
                cur += escMap[nxt] !== undefined ? escMap[nxt] : nxt;
              } else {
                cur += cleaned[i];
              }
              i++;
            }
          } else if (ch === '\\' && i + 1 < cleaned.length) {
            cur += cleaned[++i];
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (/\s/.test(ch)) {
            if (cur.length > 0) { tokens.push(cur); cur = ''; }
          } else {
            cur += ch;
          }
        }
      }
      if (cur.length > 0) tokens.push(cur);
      if (!tokens.length || tokens[0].toLowerCase() !== 'curl') {
        throw new Error('未检测到有效的 curl 开头');
      }

      let method = null;
      let forceGet = false;
      let url = '';
      const headers = [];
      const dataParts = [];
      let cookieStr = '';

      const IGNORED_VALUE_FLAGS = new Set([
        '-m', '--max-time', '--connect-timeout', '-o', '--output', '-x', '--proxy',
        '-U', '--proxy-user', '--cert', '--key', '--cacert', '--resolve',
        '--interface', '--retry', '--retry-delay', '-w', '--write-out',
        '-c', '--cookie-jar', '-D', '--dump-header'
      ]);

      for (let i = 1; i < tokens.length; i++) {
        const rawTok = tokens[i];
        let flag = rawTok;
        let inlineVal = null;
        if (rawTok.startsWith('--') && rawTok.includes('=')) {
          const eq = rawTok.indexOf('=');
          flag = rawTok.slice(0, eq);
          inlineVal = rawTok.slice(eq + 1);
        }
        const nextVal = () => (inlineVal !== null ? inlineVal : (tokens[++i] || ''));

        if (flag === '-G' || flag === '--get') {
          forceGet = true;
        } else if (flag === '-X' || flag === '--request') {
          method = nextVal().toUpperCase();
        } else if (flag === '--url') {
          url = nextVal();
        } else if (flag === '-H' || flag === '--header') {
          const h = nextVal();
          const sep = h.indexOf(':');
          if (sep > -1) {
            headers.push({ enabled: true, key: h.slice(0, sep).trim(), value: h.slice(sep + 1).trim() });
          }
        } else if (flag === '--data-urlencode') {
          dataParts.push({ raw: nextVal(), urlencode: true });
        } else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii'].includes(flag)) {
          dataParts.push({ raw: nextVal(), urlencode: false });
        } else if (flag === '-b' || flag === '--cookie') {
          // 仅支持直接的 cookie 字符串（k=v 形式）；文件路径形式（cookie jar）在浏览器里无法读取
          const cv = nextVal();
          if (cv && /=/.test(cv)) {
            cookieStr = cookieStr ? `${cookieStr}; ${cv}` : cv;
          }
        } else if (flag === '-A' || flag === '--user-agent') {
          headers.push({ enabled: true, key: 'User-Agent', value: nextVal() });
        } else if (flag === '-e' || flag === '--referer') {
          headers.push({ enabled: true, key: 'Referer', value: nextVal() });
        } else if (flag === '-u' || flag === '--user') {
          headers.push({ enabled: true, key: 'Authorization', value: 'Basic ' + btoa(nextVal()) });
        } else if (IGNORED_VALUE_FLAGS.has(flag)) {
          nextVal();
        } else if (!rawTok.startsWith('-') && !url) {
          url = rawTok;
        }
      }

      if (!url) throw new Error('未能提取目标 URL');

      const encodeDataPart = (part) => {
        if (!part.urlencode) return part.raw;
        const eq = part.raw.indexOf('=');
        if (eq === -1) return encodeURIComponent(part.raw);
        if (eq === 0) return encodeURIComponent(part.raw.slice(1));
        return `${encodeURIComponent(part.raw.slice(0, eq))}=${encodeURIComponent(part.raw.slice(eq + 1))}`;
      };

      let body = '';
      if (forceGet) {
        if (!method) method = 'GET';
        if (dataParts.length) {
          const extraQs = dataParts.map(encodeDataPart).filter(Boolean).join('&');
          if (extraQs) {
            const hashIdx = url.indexOf('#');
            const base = hashIdx > -1 ? url.slice(0, hashIdx) : url;
            const hash = hashIdx > -1 ? url.slice(hashIdx) : '';
            const joiner = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?';
            url = `${base}${joiner}${extraQs}${hash}`;
          }
        }
      } else {
        if (dataParts.length) {
          if (!method) method = 'POST';
          body = dataParts.map(encodeDataPart).join('&');
          const hasCt = headers.some(h => h.key.toLowerCase() === 'content-type');
          if (!hasCt && (dataParts.some(p => p.urlencode) || dataParts.length > 1)) {
            headers.push({ enabled: true, key: 'Content-Type', value: 'application/x-www-form-urlencoded' });
          }
        }
        if (!method) method = 'GET';
      }

      // --cookie 合并为标准 Cookie 请求头（与已有 Cookie 头去重合并）
      if (cookieStr) {
        const existing = headers.find(h => h.key.toLowerCase() === 'cookie');
        if (existing) {
          existing.value = existing.value ? `${existing.value}; ${cookieStr}` : cookieStr;
        } else {
          headers.push({ enabled: true, key: 'Cookie', value: cookieStr });
        }
      }

      this.setMethod(method);
      document.getElementById('curl-url-input').value = url;
      this.syncUrlToParams();

      this.headers = headers;
      this.renderKv('headers');

      if (body) {
        try {
          document.getElementById('curl-body-editor').value = JSON.stringify(JSON.parse(body), null, 2);
        } catch (_) {
          document.getElementById('curl-body-editor').value = body;
        }
        this.switchReqTab('body');
      } else {
        document.getElementById('curl-body-editor').value = '';
        this.switchReqTab(this.params.length ? 'params' : (this.headers.length ? 'headers' : 'params'));
      }

      showToast(`已成功解析 cURL (${method})`, 'success');
      return true;
    } catch (err) {
      showToast('cURL 解析失败: ' + err.message, 'error');
      return false;
    }
  },

  buildCurlCommand(method, url, headersArr, bodyStr) {
    const lines = [`curl -X ${method} '${url}'`];
    (headersArr || []).forEach(h => {
      if (h.enabled && h.key.trim()) {
        lines.push(`  -H '${h.key.trim()}: ${h.value}'`);
      }
    });
    if (!['GET', 'HEAD'].includes(method) && bodyStr && bodyStr.trim()) {
      let compact = bodyStr;
      try { compact = JSON.stringify(JSON.parse(bodyStr)); } catch (_) {}
      lines.push(`  -d '${compact.replace(/'/g, "'\\''")}'`);
    }
    return lines.join(' \\\n');
  },

  exportCurl() {
    const url = document.getElementById('curl-url-input').value.trim();
    if (!url) {
      showToast('请先填写请求 URL', 'warning');
      return;
    }
    copyTextSafe(this.buildCurlCommand(this.method, url, this.headers, document.getElementById('curl-body-editor').value), '已导出并复制标准 cURL 命令');
  },

  async sendRequest() {
    let url = document.getElementById('curl-url-input').value.trim();
    if (!url) {
      showToast('请输入请求 URL', 'warning');
      return;
    }
    // 自动补全协议前缀（如输入 192.168.1.10:8080/api/xxx 时默认按 http:// 处理，避免被当成相对路径）
    if (!/^https?:\/\//i.test(url)) {
      url = 'http://' + url;
      document.getElementById('curl-url-input').value = url;
      showToast('已自动补全协议前缀 http://', 'info');
    }

    const btn = document.getElementById('curl-send-btn');
    const icon = document.getElementById('curl-send-icon');
    const spin = document.getElementById('curl-send-spinner');
    const txt = document.getElementById('curl-send-text');
    const corsBanner = document.getElementById('curl-cors-banner');

    corsBanner.classList.add('hidden');
    btn.disabled = true;
    icon.classList.add('hidden');
    spin.classList.remove('hidden');
    txt.textContent = '请求中...';

    const reqHeaders = {};
    this.headers.forEach(h => {
      if (h.enabled && h.key.trim()) reqHeaders[h.key.trim()] = h.value;
    });

    let reqBody = '';
    if (!['GET', 'HEAD'].includes(this.method)) {
      reqBody = document.getElementById('curl-body-editor').value;
    }

    // 请求快照：无论成功失败都写入本地历史，防止记录丢失
    const snapshot = {
      method: this.method,
      url,
      headers: JSON.parse(JSON.stringify(this.headers.filter(h => h.enabled && h.key.trim()))),
      body: reqBody
    };

    const t0 = performance.now();
    try {
      // 等待代理探测完成，避免页面刚打开瞬间误走直连导致 CORS 失败
      if (!this.proxyReady) this.detectProxy();
      await this.proxyReady;

      // 受限头处理：代理模式改走 X-Devstudio-Fw- 前缀由本地服务还原；
      // 直连模式下浏览器会丢弃这些头，提醒用户改用代理模式
      let fetchHeaders;
      const isBlocked = k => {
        const lk = k.toLowerCase();
        return this.FORBIDDEN_HEADERS.has(lk) || lk.startsWith('proxy-') || lk.startsWith('sec-');
      };
      if (this.useProxy) {
        fetchHeaders = {};
        Object.keys(reqHeaders).forEach(k => {
          fetchHeaders[isBlocked(k) ? `X-Devstudio-Fw-${k}` : k] = reqHeaders[k];
        });
      } else {
        fetchHeaders = reqHeaders;
        if (Object.keys(reqHeaders).some(isBlocked)) {
          showToast('直连模式下浏览器禁止携带 Cookie 等受限头，请用「DevStudio启动.bat」启动（代理模式）后重试', 'warning');
        }
      }

      const opts = { method: this.method, headers: fetchHeaders };
      if (!['GET', 'HEAD'].includes(this.method) && reqBody.trim()) opts.body = reqBody;

      // 代理模式：请求发给本地服务的 /proxy，由它直连目标接口（无 CORS 限制）
      const fetchUrl = this.useProxy ? `/proxy?url=${encodeURIComponent(url)}` : url;
      const res = await fetch(fetchUrl, opts);
      const ms = Math.round(performance.now() - t0);
      const rawText = await res.text();
      const bytes = new Blob([rawText]).size;

      const resHeaders = {};
      res.headers.forEach((v, k) => { resHeaders[k] = v; });
      this.renderResHeaders(resHeaders);
      this.updateStatusBadge(res.status, res.statusText, ms, bytes);

      this.lastResponseRaw = rawText;
      try {
        const jsonObj = JSON.parse(rawText);
        this.lastResponseJson = jsonObj;
        document.getElementById('curl-res-panel-pretty').innerHTML = renderInteractiveJsonTree(jsonObj, { enablePathCopy: true });
        document.getElementById('curl-res-panel-raw').textContent = JSON.stringify(jsonObj, null, 2);
      } catch (_) {
        this.lastResponseJson = null;
        document.getElementById('curl-res-panel-pretty').innerHTML = `<pre class="whitespace-pre-wrap text-slate-300">${escapeHtml(rawText || '(空响应)')}</pre>`;
        document.getElementById('curl-res-panel-raw').textContent = rawText;
      }

      this.recordHistory({
        ...snapshot,
        ok: true,
        status: res.status,
        statusText: res.statusText || '',
        durationMs: ms,
        sizeBytes: bytes,
        responseSnippet: rawText.slice(0, this.SNIPPET_MAX),
        truncated: rawText.length > this.SNIPPET_MAX,
        error: ''
      });

      showToast(`请求完成：${res.status} (${ms} ms)`, 'success');
    } catch (err) {
      const ms = Math.round(performance.now() - t0);
      this.updateStatusBadge(0, 'CORS / Network Error', ms, 0);
      corsBanner.classList.remove('hidden');

      this.recordHistory({
        ...snapshot,
        ok: false,
        status: 0,
        statusText: 'CORS / 网络错误',
        durationMs: ms,
        sizeBytes: 0,
        responseSnippet: '',
        error: (err && err.message) ? err.message : '网络请求失败'
      });

      showToast('请求被浏览器跨域拦截或网络失败', 'error');
    } finally {
      btn.disabled = false;
      icon.classList.remove('hidden');
      spin.classList.add('hidden');
      txt.textContent = '发送请求 (Send)';
    }
  },

  updateStatusBadge(status, text, ms, bytes) {
    const badge = document.getElementById('curl-res-status');
    document.getElementById('curl-res-time').textContent = `${ms} ms`;
    document.getElementById('curl-res-size').textContent = bytes > 1024 ? `${(bytes / 1024).toFixed(2)} KB` : `${bytes} B`;

    if (status >= 200 && status < 300) {
      badge.className = 'px-2 py-0.5 rounded-md font-semibold bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400';
      badge.textContent = `${status} ${text || 'OK'}`;
    } else if (status >= 400) {
      badge.className = 'px-2 py-0.5 rounded-md font-semibold bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400';
      badge.textContent = `${status} ${text || 'Error'}`;
    } else {
      badge.className = 'px-2 py-0.5 rounded-md font-semibold bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400';
      badge.textContent = text || '请求异常';
    }
  },

  renderResHeaders(headersObj) {
    const keys = Object.keys(headersObj);
    document.getElementById('curl-res-headers-badge').textContent = keys.length;
    const el = document.getElementById('curl-res-panel-headers');
    if (!keys.length) {
      el.innerHTML = `<div class="text-slate-400 py-4 text-center">暂无响应头</div>`;
      return;
    }
    el.innerHTML = keys.map(k => `
      <div class="flex items-start gap-3 py-1.5 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-100 dark:border-slate-800">
        <span class="font-mono font-semibold text-slate-700 dark:text-slate-300 w-1/3 break-all">${escapeHtml(k)}</span>
        <span class="font-mono text-slate-500 dark:text-slate-400 flex-1 break-all">${escapeHtml(headersObj[k])}</span>
      </div>
    `).join('');
  },

  runMockResponse() {
    document.getElementById('curl-cors-banner').classList.add('hidden');
    const mock = {
      code: 200,
      message: 'success (Mock 模拟响应)',
      request: {
        method: this.method,
        url: document.getElementById('curl-url-input').value
      },
      data: {
        traceId: 'tr_9928174abx',
        items: [
          { id: 1, name: 'Gateway-HK', status: 'healthy' },
          { id: 2, name: 'Gateway-SG', status: 'healthy' }
        ]
      }
    };
    const raw = JSON.stringify(mock, null, 2);
    this.lastResponseJson = mock;
    this.lastResponseRaw = raw;
    this.updateStatusBadge(200, 'OK (Mock)', 15, new Blob([raw]).size);
    this.renderResHeaders({ 'content-type': 'application/json', 'x-mock-engine': 'DevStudio' });
    document.getElementById('curl-res-panel-pretty').innerHTML = renderInteractiveJsonTree(mock, { enablePathCopy: true });
    document.getElementById('curl-res-panel-raw').textContent = raw;
    showToast('已生成模拟响应数据', 'success');
  },

  // ================== 请求历史：记录 / 恢复 / 重发 / 备份 ==================

  loadHistory() {
    try {
      const raw = JSON.parse(localStorage.getItem(this.HISTORY_KEY) || '[]');
      if (Array.isArray(raw)) this.mergeHistory(raw);
    } catch (_) {
      // 存储不可用时保持内存中的记录
    }
    this.historyLoaded = true;
  },

  saveHistory() {
    try {
      // 写入前先与存储中的最新版本合并：多个标签页同时开着时，旧标签页不会覆盖掉其它标签页的新记录
      const raw = JSON.parse(localStorage.getItem(this.HISTORY_KEY) || '[]');
      if (Array.isArray(raw)) this.mergeHistory(raw);
      localStorage.setItem(this.HISTORY_KEY, JSON.stringify(this.history));
    } catch (_) {
      // localStorage 不可用（隐私模式 / 配额满）时仅保留在内存中，本次会话不丢失
    }
  },

  // 合并「本页内存」与「存储中」的记录：按 id 去重，同一条取改动时间更新的版本，再剔除已删除的
  mergeHistory(stored) {
    const map = new Map();
    const rev = i => i.mts || i.ts || 0;
    const put = i => {
      if (!i || !i.id) return;
      const cur = map.get(i.id);
      if (!cur || rev(i) >= rev(cur)) map.set(i.id, i);
    };
    stored.forEach(put);
    this.history.forEach(put);
    this.loadTomb();
    this.history = Array.from(map.values())
      .filter(i => !this.tomb.has(i.id))
      .sort((a, b) => (b.ts || 0) - (a.ts || 0));
    if (this.history.length > this.HISTORY_MAX) this.history.length = this.HISTORY_MAX;
  },

  // 已删除记录的标记：防止其它还开着旧数据的标签页把它们又写回来
  // 每次都重新读取而不做缓存，否则其它标签页新产生的删除标记在本页看不到
  loadTomb() {
    try {
      const arr = JSON.parse(localStorage.getItem(this.TOMB_KEY) || '[]');
      this.tomb = new Set(Array.isArray(arr) ? arr : []);
    } catch (_) {
      this.tomb = new Set();
    }
  },

  saveTomb() {
    try {
      // 只保留最近 500 个，避免无限增长
      localStorage.setItem(this.TOMB_KEY, JSON.stringify(Array.from(this.tomb).slice(-500)));
    } catch (_) {}
  },

  tombstone(ids) {
    this.loadTomb();
    ids.forEach(id => this.tomb.add(id));
    this.saveTomb();
  },

  updateHistoryBadge() {
    const el = document.getElementById('curl-history-badge');
    const totalEl = document.getElementById('curl-history-total');
    if (el) el.textContent = String(this.history.length);
    if (totalEl) totalEl.textContent = String(this.history.length);
  },

  recordHistory(entry) {
    this.history.unshift({
      id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ts: Date.now(),
      // 新请求归入当前选中的分组（选中「全部」时归入未分组）
      group: this.groupForNewRecord(),
      ...entry
    });
    if (this.history.length > this.HISTORY_MAX) {
      this.history.length = this.HISTORY_MAX;
    }
    this.saveHistory();
    this.updateHistoryBadge();
    // 面板处于展开状态时，实时刷新列表
    const panel = document.getElementById('curl-history-panel');
    if (panel && !panel.classList.contains('hidden')) this.renderHistoryList();
  },

  formatTs(ts) {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  },

  historyStatusPill(item) {
    if (!item.ok) return '<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400">失败</span>';
    if (item.status >= 200 && item.status < 300) return `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">${item.status}</span>`;
    if (item.status >= 400) return `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400">${item.status}</span>`;
    return `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400">${item.status}</span>`;
  },

  detectProxy() {
    // 页面若由本地服务（server.mjs）提供，则存在 /proxy 代理：
    // 请求经本机网络层转发到目标接口，彻底绕过浏览器 CORS 跨域限制（效果等同 Apifox）
    this.proxyReady = fetch('/proxy-health', { method: 'GET' })
      .then(r => { this.useProxy = r.ok; })
      .catch(() => { this.useProxy = false; });
  },

  toggleHistoryPanel() {
    const panel = document.getElementById('curl-history-panel');
    const splitter = document.getElementById('curl-history-splitter');
    if (panel.classList.contains('hidden')) {
      this.renderHistoryList();
      panel.classList.remove('hidden');
      if (splitter) splitter.classList.remove('hidden');
    } else {
      panel.classList.add('hidden');
      if (splitter) splitter.classList.add('hidden');
    }
  },

  renderHistoryList() {
    const el = document.getElementById('curl-history-list');
    this.updateHistoryBadge();
    this.renderGroupBar();

    if (!this.history.length) {
      el.innerHTML = `<div class="text-center py-8 text-[11px] text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl leading-relaxed">暂无请求记录<br/>每次发送请求都会自动记录（含失败请求）<br/>点击任意记录即可还原那次请求</div>`;
      return;
    }

    // 「全部」视图下按分组分段展示（可折叠）；选中某个分组时只展示该组
    const all = this.activeGroup === '__all__' || !this.groups.includes(this.activeGroup);
    const groupsInView = all ? this.groups : [this.activeGroup];
    let html = '';
    groupsInView.forEach(g => {
      const items = this.history.filter(i => this.groupOf(i) === g);
      if (!items.length) return;
      if (!all) {
        html += items.map(i => this.renderHistoryCard(i)).join('');
        return;
      }
      const gi = this.groups.indexOf(g);
      const collapsed = this.collapsedGroups.includes(g);
      html += `
        <div>
          <div onclick="CurlModule.toggleGroupCollapse(${gi})" title="点击折叠 / 展开该分组" class="flex items-center gap-1 px-1 pb-1.5 cursor-pointer select-none">
            <svg class="w-3 h-3 shrink-0 text-slate-400 transition-transform duration-150 ${collapsed ? '-rotate-90' : ''}" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">${escapeHtml(g)}</span>
            <span class="px-1.5 rounded-full text-[10px] font-bold bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">${items.length}</span>
          </div>
          ${collapsed ? '' : `<div class="space-y-2">${items.map(i => this.renderHistoryCard(i)).join('')}</div>`}
        </div>`;
    });
    el.innerHTML = html || `<div class="text-center py-8 text-[11px] text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl leading-relaxed">分组「${escapeHtml(this.activeGroup)}」暂无记录<br/>选中该分组后发送请求，会自动记入此分组</div>`;
  },

  // 单条历史卡片（整卡可点击还原，悬停显示操作）
  renderHistoryCard(item) {
      const mc = this.METHOD_COLORS[item.method] || this.METHOD_COLORS.GET;
      const bodyPreview = item.body && item.body.trim()
        ? `<div class="mt-1.5 font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate" title="${escapeHtml(item.body)}">Body: ${escapeHtml(item.body.slice(0, 120))}${item.body.length > 120 ? '…' : ''}</div>`
        : '';
      const errLine = !item.ok && item.error
        ? `<div class="mt-1 text-[10px] text-amber-600 dark:text-amber-400 truncate" title="${escapeHtml(item.error)}">⚠ ${escapeHtml(item.error)}</div>`
        : '';
      return `
        <div
          onclick="CurlModule.restoreHistoryItem('${item.id}')"
          title="点击还原这次请求（含当时保存的响应内容）"
          class="group cursor-pointer p-2.5 rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 hover:border-orange-400/70 hover:bg-orange-50/40 dark:hover:bg-orange-500/5 transition-colors"
        >
          <div class="flex items-center gap-1.5">
            <span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold ${mc} shrink-0">${escapeHtml(item.method)}</span>
            <span class="font-mono text-[11px] text-slate-800 dark:text-slate-100 flex-1 min-w-0 truncate" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</span>
          </div>
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
            ${this.historyStatusPill(item)}
            <span class="font-mono text-[10px] text-slate-400">${item.durationMs || 0} ms</span>
            <span class="font-mono text-[10px] text-slate-400 ml-auto">${this.formatTs(item.ts)}</span>
          </div>
          ${bodyPreview}
          ${errLine}
          <div class="mt-1.5 hidden group-hover:flex items-center gap-1.5">
            <button onclick="event.stopPropagation(); CurlModule.resendHistoryItem('${item.id}')" class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-orange-500 hover:bg-orange-600 text-white cursor-pointer">重新发送</button>
            <button onclick="event.stopPropagation(); CurlModule.copyHistoryCurl('${item.id}')" class="px-2 py-0.5 rounded-md text-[10px] font-medium bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 hover:border-orange-400 cursor-pointer">复制 cURL</button>
            <select onchange="event.stopPropagation(); CurlModule.moveItemToGroup('${item.id}', this.value)" title="移动到其他分组" class="max-w-[92px] px-1 py-0.5 rounded-md text-[10px] bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 cursor-pointer focus:outline-none focus:border-orange-400">
              ${this.groups.map((g, gi) => `<option value="${gi}" ${this.groupOf(item) === g ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('')}
              <option value="__new__">＋ 新建分组</option>
            </select>
            <button onclick="event.stopPropagation(); CurlModule.deleteHistoryItem('${item.id}')" class="ml-auto px-2 py-0.5 rounded-md text-[10px] font-medium text-slate-400 hover:text-red-500 cursor-pointer">删除</button>
          </div>
        </div>`;
  },

  findHistoryItem(id) {
    return this.history.find(i => i.id === id) || null;
  },

  restoreHistoryItem(id, silent = false) {
    const item = this.findHistoryItem(id);
    if (!item) return;
    this.setMethod(item.method);
    document.getElementById('curl-url-input').value = item.url;
    this.syncUrlToParams();
    this.headers = (item.headers || []).map(h => ({ enabled: true, key: h.key, value: h.value }));
    this.renderKv('headers');
    document.getElementById('curl-body-editor').value = item.body || '';
    this.switchReqTab(item.body && item.body.trim() ? 'body' : 'params');

    // 页面整体还原为那次请求：连当时保存的响应一起展示
    this.renderRecordedResponse(item);
    if (!silent) showToast('已还原这次请求（展示当时保存的响应）', 'success');
  },

  renderRecordedResponse(item) {
    document.getElementById('curl-cors-banner').classList.add('hidden');
    const raw = item.responseSnippet || '';
    this.lastResponseRaw = raw;
    const badgeText = item.ok ? `${item.statusText || 'OK'}` : `${item.error || '请求失败'}`;
    this.updateStatusBadge(item.ok ? item.status : 0, `${badgeText} · 历史`, item.durationMs || 0, item.sizeBytes || 0);

    // 历史记录未保存响应头
    document.getElementById('curl-res-headers-badge').textContent = '0';
    document.getElementById('curl-res-panel-headers').innerHTML = `<div class="text-slate-400 py-4 text-center">历史记录未保存响应头，点击「重新发送」可获取实时响应头</div>`;

    if (!raw) {
      this.lastResponseJson = null;
      document.getElementById('curl-res-panel-pretty').innerHTML = `<div class="text-slate-400 text-xs font-sans py-6 text-center">该记录没有保存响应内容，可「重新发送」获取</div>`;
      document.getElementById('curl-res-panel-raw').textContent = '';
      return;
    }
    try {
      const jsonObj = JSON.parse(raw);
      this.lastResponseJson = jsonObj;
      document.getElementById('curl-res-panel-pretty').innerHTML = renderInteractiveJsonTree(jsonObj, { enablePathCopy: true });
      document.getElementById('curl-res-panel-raw').textContent = JSON.stringify(jsonObj, null, 2);
    } catch (_) {
      this.lastResponseJson = null;
      document.getElementById('curl-res-panel-pretty').innerHTML = `<pre class="whitespace-pre-wrap text-slate-300">${escapeHtml(raw)}</pre>`;
      document.getElementById('curl-res-panel-raw').textContent = raw;
    }
  },

  async resendHistoryItem(id) {
    const item = this.findHistoryItem(id);
    if (!item) return;
    this.setMethod(item.method);
    document.getElementById('curl-url-input').value = item.url;
    this.syncUrlToParams();
    this.headers = (item.headers || []).map(h => ({ enabled: true, key: h.key, value: h.value }));
    this.renderKv('headers');
    document.getElementById('curl-body-editor').value = item.body || '';
    await this.sendRequest();
  },

  copyHistoryCurl(id) {
    const item = this.findHistoryItem(id);
    if (!item) return;
    copyTextSafe(this.buildCurlCommand(item.method, item.url, item.headers, item.body), '已复制该条历史记录的 cURL 命令');
  },

  deleteHistoryItem(id) {
    this.history = this.history.filter(i => i.id !== id);
    this.tombstone([id]);
    this.saveHistory();
    this.renderHistoryList();
    showToast('已删除该条记录', 'info');
  },

  clearHistory() {
    if (!this.history.length) {
      showToast('当前没有历史记录', 'info');
      return;
    }
    if (!window.confirm(`确定要清空全部 ${this.history.length} 条请求历史吗？此操作不可恢复（建议先导出备份）。`)) return;
    // 本页与存储中的记录全部标记为已删除，避免其它标签页把它们写回来
    const ids = new Set(this.history.map(i => i.id));
    try {
      JSON.parse(localStorage.getItem(this.HISTORY_KEY) || '[]').forEach(i => { if (i && i.id) ids.add(i.id); });
    } catch (_) {}
    this.history = [];
    this.tombstone(Array.from(ids));
    this.saveHistory();
    this.renderHistoryList();
    showToast('已清空全部请求历史', 'success');
  },

  exportHistory() {
    if (!this.history.length) {
      showToast('当前没有历史记录可导出', 'warning');
      return;
    }
    const blob = new Blob([JSON.stringify(this.history, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `devstudio-curl-history-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出历史备份 JSON 文件', 'success');
  },

  handleHistoryImport(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const arr = JSON.parse(ev.target.result);
        if (!Array.isArray(arr)) throw new Error('备份文件格式不正确');
        const existIds = new Set(this.history.map(i => i.id));
        let added = 0;
        this.loadTomb();
        arr.forEach(item => {
          if (item && item.url && item.method && !existIds.has(item.id)) {
            this.history.push(item);
            existIds.add(item.id);
            // 导入备份属于明确的找回操作，已删除的记录允许恢复
            this.tomb.delete(item.id);
            added++;
          }
        });
        this.saveTomb();
        // 按时间倒序排列并截断到上限
        this.history.sort((a, b) => (b.ts || 0) - (a.ts || 0));
        if (this.history.length > this.HISTORY_MAX) this.history.length = this.HISTORY_MAX;
        // 备份里可能带有本机没有的分组名，补进来
        this.ensureGroupsFromHistory();
        this.saveHistory();
        this.renderHistoryList();
        showToast(`导入完成：新增 ${added} 条记录`, added ? 'success' : 'info');
      } catch (err) {
        showToast('导入失败：' + err.message, 'error');
      }
    };
    reader.readAsText(file);
  },

  // ================== 请求分组：像 Apifox 一样按组管理历史 ==================

  groupOf(item) {
    return item.group || this.DEFAULT_GROUP;
  },

  // 新请求归入当前选中的分组；选中「全部」时归入未分组
  groupForNewRecord() {
    return this.activeGroup !== '__all__' && this.groups.includes(this.activeGroup) ? this.activeGroup : this.DEFAULT_GROUP;
  },

  loadGroups() {
    try {
      const arr = JSON.parse(localStorage.getItem(this.GROUPS_KEY) || 'null');
      if (Array.isArray(arr)) this.groups = arr.filter(g => typeof g === 'string' && g);
    } catch (_) {}
    if (!this.groups.includes(this.DEFAULT_GROUP)) this.groups.unshift(this.DEFAULT_GROUP);
    this.ensureGroupsFromHistory();
    try {
      const saved = localStorage.getItem(this.GROUP_ACTIVE_KEY);
      if (saved === '__all__' || this.groups.includes(saved)) this.activeGroup = saved;
    } catch (_) {}
  },

  saveGroups() {
    try { localStorage.setItem(this.GROUPS_KEY, JSON.stringify(this.groups)); } catch (_) {}
    try { localStorage.setItem(this.GROUP_ACTIVE_KEY, this.activeGroup); } catch (_) {}
  },

  // 历史记录里出现过的分组名都保证存在于分组列表（兼容导入的备份）
  ensureGroupsFromHistory() {
    let changed = false;
    this.history.forEach(i => {
      if (i.group && !this.groups.includes(i.group)) { this.groups.push(i.group); changed = true; }
    });
    if (changed) this.saveGroups();
  },

  // 分组栏：下拉选择要查看的分组（分组再多也只占一行）；选中的分组同时是新请求的归入位置
  renderGroupBar() {
    const sel = document.getElementById('curl-group-select');
    const manage = document.getElementById('curl-group-manage');
    if (!sel || !manage) return;
    const countOf = g => this.history.filter(i => this.groupOf(i) === g).length;
    // 下拉框取值：0 = 全部分组，n = 第 n 个分组
    const idx = this.activeGroup === '__all__' || !this.groups.includes(this.activeGroup) ? 0 : this.groups.indexOf(this.activeGroup) + 1;
    sel.innerHTML = `<option value="0">全部分组（${this.history.length}）</option>` +
      this.groups.map((g, i) => `<option value="${i + 1}">${escapeHtml(g)}（${countOf(g)}）</option>`).join('');
    sel.value = String(idx);

    const sb = 'px-2 py-1 rounded-lg text-[11px] font-medium bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 hover:border-orange-400/70 cursor-pointer transition-colors';
    // 「未分组」是系统默认分组，只读不可改名 / 删除
    const manageable = idx > 0 && this.activeGroup !== this.DEFAULT_GROUP;
    const target = idx > 0 ? this.activeGroup : this.DEFAULT_GROUP;
    manage.innerHTML = `<div class="flex items-center gap-1.5">
        ${manageable ? `<button onclick="CurlModule.renameGroup()" class="${sb}">重命名</button>
        <button onclick="CurlModule.deleteGroup()" class="px-2 py-1 rounded-lg text-[11px] font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 border border-red-200/70 dark:border-red-500/20 cursor-pointer transition-colors">删除分组</button>` : ''}
        <span class="text-[10px] text-slate-400 truncate">新请求记入「${escapeHtml(target)}」</span>
      </div>`;
  },

  setGroupFilter(idx) {
    this.activeGroup = idx === 0 ? '__all__' : (this.groups[idx - 1] || '__all__');
    this.saveGroups();
    this.renderHistoryList();
  },

  toggleGroupCollapse(gi) {
    const g = this.groups[gi];
    if (!g) return;
    this.collapsedGroups = this.collapsedGroups.includes(g) ? this.collapsedGroups.filter(x => x !== g) : [...this.collapsedGroups, g];
    this.renderHistoryList();
  },

  createGroup(keepFilter = false) {
    const name = (window.prompt('请输入新分组名称（例如：登录接口 / 活动配置 / 线上排查）') || '').trim();
    if (!name) return null;
    if (this.groups.includes(name)) {
      showToast('该分组已存在', 'warning');
      return null;
    }
    this.groups.push(name);
    if (!keepFilter) this.activeGroup = name;
    this.saveGroups();
    this.renderHistoryList();
    showToast(keepFilter ? `已创建分组「${name}」` : `已创建分组「${name}」，现在发送的请求会记入该分组`, 'success');
    return name;
  },

  renameGroup() {
    const old = this.activeGroup;
    if (old === '__all__' || old === this.DEFAULT_GROUP) {
      showToast(`「${this.DEFAULT_GROUP}」是系统默认分组，不能重命名`, 'warning');
      return;
    }
    const name = (window.prompt(`重命名分组「${old}」`, old) || '').trim();
    if (!name || name === old) return;
    if (this.groups.includes(name)) {
      showToast('已存在同名分组', 'warning');
      return;
    }
    this.groups = this.groups.map(g => (g === old ? name : g));
    this.history.forEach(i => { if (i.group === old) { i.group = name; i.mts = Date.now(); } });
    this.activeGroup = name;
    this.saveGroups();
    this.saveHistory();
    this.renderHistoryList();
    showToast(`分组已重命名为「${name}」`, 'success');
  },

  deleteGroup() {
    const name = this.activeGroup;
    if (name === '__all__' || name === this.DEFAULT_GROUP) {
      showToast(`「${this.DEFAULT_GROUP}」是系统默认分组，不能删除`, 'warning');
      return;
    }
    const n = this.history.filter(i => this.groupOf(i) === name).length;
    if (!window.confirm(`删除分组「${name}」？\n组内 ${n} 条请求记录会移到「${this.DEFAULT_GROUP}」，记录本身不会被删除。`)) return;
    this.history.forEach(i => { if (i.group === name) i.group = this.DEFAULT_GROUP; });
    this.groups = this.groups.filter(g => g !== name);
    this.activeGroup = '__all__';
    this.saveGroups();
    this.saveHistory();
    this.renderHistoryList();
    showToast('分组已删除，记录已移到「未分组」', 'info');
  },

  // 卡片上的下拉：value 为分组下标，'__new__' 表示新建一个分组并移入
  moveItemToGroup(id, value) {
    const item = this.findHistoryItem(id);
    if (!item) return;
    const target = value === '__new__' ? this.createGroup(true) : this.groups[Number(value)];
    if (!target) {
      this.renderHistoryList();
      return;
    }
    item.group = target;
    // 记录改动时间：多标签页合并时以较新的改动为准
    item.mts = Date.now();
    this.saveHistory();
    this.renderHistoryList();
    showToast(`已移动到分组「${target}」`, 'success');
  },

  sendResponseToJsonParser() {
    if (!this.lastResponseRaw) {
      showToast('请先发送请求获取响应结果', 'warning');
      return;
    }
    const formatted = this.lastResponseJson
      ? JSON.stringify(this.lastResponseJson, null, 2)
      : this.lastResponseRaw;
    switchToolModule('json-parser');
    document.getElementById('json-input-editor').value = formatted;
    JsonModule.onInput();
    showToast('已将响应体发送至 JSON 解析器', 'success');
  }
};
