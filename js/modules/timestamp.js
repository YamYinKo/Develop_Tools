// =========================================================================
// 模块 5 实现：时间戳转换器 (TimestampModule)
// =========================================================================
const TimestampModule = {
  tz: 'local',
  dtMs: null,

  ZONES: [
    ['UTC', 'UTC 标准时间'],
    ['Asia/Shanghai', '中国 (UTC+8)'],
    ['Asia/Tokyo', '日本东京 (UTC+9)'],
    ['Asia/Seoul', '韩国首尔 (UTC+9)'],
    ['Asia/Singapore', '新加坡 (UTC+8)'],
    ['Asia/Dubai', '迪拜 (UTC+4)'],
    ['Asia/Kolkata', '印度 (UTC+5:30)'],
    ['Europe/London', '英国伦敦'],
    ['Europe/Berlin', '德国柏林'],
    ['America/New_York', '美国纽约'],
    ['America/Los_Angeles', '美国洛杉矶'],
    ['Australia/Sydney', '澳大利亚悉尼']
  ],

  init() {
    let localName = '本地时区';
    try { localName += `（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`; } catch (_) {}
    document.getElementById('ts-tz').innerHTML =
      `<option value="local">${escapeHtml(localName)}</option>` +
      this.ZONES.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join('');
    try {
      const saved = localStorage.getItem('devstudio_ts_tz');
      if (saved === 'local' || this.ZONES.some(z => z[0] === saved)) {
        this.tz = saved;
        document.getElementById('ts-tz').value = saved;
      }
    } catch (_) {}
    setInterval(() => this.tick(), 250);
    this.tick();
    this.fillNow();
    this.renderQuick();
  },

  pad(n) {
    return String(n).padStart(2, '0');
  },

  // 取某时刻在指定时区的「墙上时间」各字段
  partsInZone(d, tz) {
    if (tz === 'local') {
      return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds(), w: d.getDay() };
    }
    const o = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short'
    }).formatToParts(d).forEach(p => { if (p.type !== 'literal') o[p.type] = p.value; });
    return {
      y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second,
      w: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday] || 0
    };
  },

  fmtInZone(ms, tz) {
    const p = this.partsInZone(new Date(ms), tz);
    const date = `${p.y}-${this.pad(p.m)}-${this.pad(p.d)}`;
    const time = `${this.pad(p.h)}:${this.pad(p.mi)}:${this.pad(p.s)}`;
    return { ...p, date, time, standard: `${date} ${time}`, weekday: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][p.w] };
  },

  offsetMinutes(ms, tz) {
    if (tz === 'local') return -new Date(ms).getTimezoneOffset();
    const p = this.partsInZone(new Date(ms), tz);
    return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000) / 60000);
  },

  offsetLabel(ms) {
    const total = this.offsetMinutes(ms, this.tz);
    const abs = Math.abs(total);
    return `UTC${total < 0 ? '-' : '+'}${this.pad(Math.floor(abs / 60))}:${this.pad(abs % 60)}`;
  },

  // 指定时区的「墙上时间」→ 真实时刻（UTC 毫秒）：先按 UTC 猜测，再用该时刻的偏移量校正
  tsForWall(y, mo, d, h, mi, s, tz) {
    const wall = Date.UTC(y, mo - 1, d, h, mi, s);
    let ts = wall;
    for (let i = 0; i < 3; i++) {
      const p = this.partsInZone(new Date(ts), tz);
      ts = wall - (Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000);
    }
    return ts;
  },

  humanize(ms) {
    const past = ms >= 0;
    const abs = Math.abs(ms);
    const units = [['年', 365 * 86400000], ['个月', 30 * 86400000], ['天', 86400000], ['小时', 3600000], ['分钟', 60000], ['秒', 1000]];
    for (const [u, v] of units) {
      if (abs >= v) return `${Math.floor(abs / v)} ${u}${past ? '前' : '后'}`;
    }
    return '刚刚';
  },

  // 实时刷新当前时间戳
  tick() {
    const elS = document.getElementById('ts-now-s');
    if (!elS) return;
    const ms = Date.now();
    elS.textContent = String(Math.floor(ms / 1000));
    document.getElementById('ts-now-ms').textContent = String(ms);
    document.getElementById('ts-now-text').textContent = `${this.fmtInZone(ms, this.tz).standard} ${this.offsetLabel(ms)}`;
    const offset = this.offsetLabel(ms);
    document.getElementById('ts-tz-offset').textContent = this.tz === 'local' ? offset : `${offset} · ${this.tz}`;
  },

  setTimezone(tz) {
    this.tz = tz;
    try { localStorage.setItem('devstudio_ts_tz', tz); } catch (_) {}
    // 保留「日期 → 时间戳」里已选的真实时刻，按新时区重新显示
    this.tick();
    this.syncDtInput();
    this.convert();
    this.renderQuick();
  },

  fillNow() {
    this.dtMs = Date.now();
    this.syncDtInput();
    this.convert();
  },

  // datetime-local 控件里显示的是「所选时区」的墙上时间
  syncDtInput() {
    if (this.dtMs === null) return;
    const f = this.fmtInZone(this.dtMs, this.tz);
    document.getElementById('ts-dt-input').value = `${f.date}T${f.time}`;
  },

  convert() {
    const now = Date.now();
    const outTs = document.getElementById('ts-to-date-result');
    const hint = document.getElementById('ts-unit-hint');
    const raw = document.getElementById('ts-input').value.trim();
    const emptyRow = '<div class="text-slate-400 text-xs font-sans py-4 text-center">输入时间戳后自动转换，秒 / 毫秒 / 微秒 / 纳秒自动识别</div>';
    const badRow = '<div class="text-red-500 text-xs font-sans py-4 text-center">格式不正确：请输入纯数字时间戳，如 1762944000 或 1762944000000</div>';

    if (!raw) {
      hint.textContent = '';
      outTs.innerHTML = emptyRow;
    } else if (!/^-?\d+$/.test(raw)) {
      hint.textContent = '';
      outTs.innerHTML = badRow;
    } else {
      const abs = Math.abs(Number(raw));
      const unit = abs >= 1e17 ? ['ns', '纳秒'] : abs >= 1e14 ? ['us', '微秒'] : abs >= 1e11 ? ['ms', '毫秒'] : ['s', '秒'];
      const ms = (raw.startsWith('-') ? -1 : 1) * (unit[0] === 'ns' ? abs / 1e6 : unit[0] === 'us' ? abs / 1e3 : unit[0] === 'ms' ? abs : abs * 1000);
      if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) {
        hint.textContent = '';
        outTs.innerHTML = badRow;
      } else {
        const f = this.fmtInZone(Math.floor(ms), this.tz);
        hint.textContent = `已识别为${unit[1]}级时间戳`;
        outTs.innerHTML =
          copyRow('标准格式', f.standard, 'font-semibold') +
          copyRow('星期', f.weekday) +
          copyRow('ISO 8601', `${f.date}T${f.time}${this.offsetLabel(Math.floor(ms)).replace('UTC', '')}`) +
          copyRow('UTC 时间', new Date(Math.floor(ms)).toISOString().replace('.000Z', 'Z')) +
          copyRow('相对现在', this.humanize(now - ms)) +
          copyRow('秒级', String(Math.floor(ms / 1000))) +
          copyRow('毫秒级', String(Math.floor(ms)));
      }
    }

    const outDt = document.getElementById('ts-to-stamp-result');
    const m = document.getElementById('ts-dt-input').value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) {
      this.dtMs = null;
      outDt.innerHTML = '<div class="text-slate-400 text-xs font-sans py-4 text-center">选择或输入日期时间后自动转换</div>';
    } else {
      const [y, mo, d, h, mi, s] = m.slice(1).map(x => (x === undefined ? 0 : +x));
      const ms = this.tz === 'local'
        ? new Date(y, mo - 1, d, h, mi, s).getTime()
        : this.tsForWall(y, mo, d, h, mi, s, this.tz);
      this.dtMs = ms;
      const f = this.fmtInZone(ms, this.tz);
      const hl = 'font-semibold text-orange-600 dark:text-orange-400';
      outDt.innerHTML =
        copyRow('秒级 · 10 位', String(Math.floor(ms / 1000)), hl) +
        copyRow('毫秒级 · 13 位', String(ms), hl) +
        copyRow('所选时区', `${f.standard} ${this.offsetLabel(ms)}`) +
        copyRow('UTC 时间', new Date(ms).toISOString().replace('.000Z', 'Z'));
    }
  },

  // 常用零点时间点（按所选时区计算）
  renderQuick() {
    const now = Date.now();
    const f = this.fmtInZone(now, this.tz);
    const start = (y, mo, d) => (this.tz === 'local' ? new Date(y, mo - 1, d).getTime() : this.tsForWall(y, mo, d, 0, 0, 0, this.tz));
    const today = start(f.y, f.m, f.d);
    const day = 86400000;
    const items = [
      ['今天 00:00:00', today],
      ['本周一 00:00:00', today - ((f.w + 6) % 7) * day],
      ['本月 1 日 00:00:00', start(f.y, f.m, 1)],
      ['今年 1 月 1 日', start(f.y, 1, 1)],
      ['7 天前', now - 7 * day],
      ['30 天后', now + 30 * day]
    ];
    document.getElementById('ts-quick').innerHTML = items.map(([label, ms]) => {
      const sec = String(Math.floor(ms / 1000));
      return `<div onclick="copyTextSafe('${sec}', '已复制秒级时间戳：${label}')" title="点击复制秒级时间戳" class="cursor-pointer px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 hover:border-orange-400/70 hover:bg-orange-50/50 dark:hover:bg-orange-500/5 transition-colors">
        <div class="text-[10px] text-slate-400 font-sans">${label}</div>
        <div class="font-mono text-xs font-semibold text-slate-800 dark:text-slate-100 tabular-nums">${sec}</div>
      </div>`;
    }).join('');
  }
};
