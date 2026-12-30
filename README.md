# DevStudio Hub · 模块化开发者工作台

一款开箱即用、零构建依赖的纯前端开发者工具箱（HTML / CSS / JS），内置 6 个高频开发工具模块，支持 **GitHub Pages 直接在线使用**、**本地双击打开**，也附带可选的 **零依赖 Node.js 本地跨域代理** 以便调试内网接口。

---

## 核心功能模块

| 分类 | 工具模块 | 主要能力 |
| :--- | :--- | :--- |
| **数据解析** | **JSON 解析器** | 实时语法校验与行号定位、格式化/压缩、转义/去转义、文件导入与拖拽、可折叠树形检视、搜索高亮、点击复制 `JSONPath` 与节点值 |
| **数据解析** | **YAML 解析器** | `js-yaml` 精准行号语法校验、格式化重排、实时转格式化/单行 JSON 或树形结构、一键发送到 JSON 解析器、导出 `.json` / `.yaml` |
| **接口调试** | **cURL 接口调试** | 直接粘贴 cURL 命令自动拆解 Method / URL / Query / Headers / Cookie / Body、分组管理本地请求历史、备份导出导入、内置 Mock、本地代理模式无 CORS 限制 |
| **对比与转换** | **Diff 对比器（含多版本文件库）** | JSON 结构对比（自动忽略字段顺序，可选忽略数组顺序）与按行文本对比、字符级差异高亮、**按文件 + 版本号（`v1`/`v2`/`v3`…）持久化归档**、任意版本回溯对比/跨文件对比、**自动识别文件类型（YAML / JSON / TOML / ENV / INI / CONF / XML / SQL / MD 等，不确定默认 `.txt`）并按真实后缀下载**、JSON 备份导入导出 |
| **对比与转换** | **时间戳转换** | 实时秒/毫秒时间戳（点击复制）、多时区切换、时间戳 ⇄ 日期双向互转（自动识别秒/毫秒/微秒/纳秒）、常用零点快捷时间点 |
| **编解码** | **编解码全家桶** | Base64（支持中文、URL-safe、图片 ⇄ Data URL 预览与魔数识别）、URL Encode/Decode、Unicode 中文转义 |

> **IDEA 风格自由布局**：全局侧边栏、各工具左右编辑区、Diff 编辑区与对比结果区（上下高度）、右侧「文件版本库 / 请求历史」面板均支持**拖拽分割条自由拉宽拉高**，**双击分割条恢复默认比例**，布局尺寸自动持久化保存。

---

## 快速使用

### 方式一：纯前端使用（无需任何环境）
- **在线访问**：在 GitHub 仓库开启 **GitHub Pages** 后直接打开网页即可使用。
- **本地双击**：直接双击根目录的 `index.html` 即可在浏览器中使用（JSON、YAML、Diff 多版本文件库、时间戳、编解码均 100% 本地运行）。

> 注：纯浏览器模式下，数据保存在本机浏览器的 IndexedDB / localStorage 中，不会上传到任何服务器。

### 方式二：开启可选 Node.js 本地代理（调试内网 / 跨域接口）
当你需要在「cURL 接口调试」中访问公司内网接口（如 `http://192.168.x.x:...`）、未开启 CORS 的服务，或携带 `Cookie` / `User-Agent` / `Referer` 等受限请求头时，运行零依赖的 `server.mjs`：

```bash
node server.mjs
```

或在 Windows 下直接双击 `DevStudio启动.bat`，自动在 `http://127.0.0.1:8741/` 启动服务并打开浏览器。

- 支持自定义端口：`PORT=9000 node server.mjs`
- 无需 `npm install`，仅使用 Node.js 内置标准库（推荐 Node.js 18+）。

---

## 项目结构

```text
devstudio-hub/
├── index.html                  # 主页面骨架与视图容器
├── css/
│   └── app.css                 # 自定义滚动条、折叠侧边栏、树形节点与弹窗动画样式
├── js/
│   ├── core.js                 # 工具注册中心 (TOOL_REGISTRY)、路由、主题、Toast、通用 JSON 树
│   ├── modules/
│   │   ├── json-parser.js      # JSON 解析器
│   │   ├── yaml-parser.js      # YAML 解析器
│   │   ├── curl-client.js      # cURL 接口调试与分组历史
│   │   ├── diff-vault.js       # Diff 对比器与 IndexedDB 多版本文件库
│   │   ├── timestamp.js        # 时间戳转换器
│   │   └── codec.js            # Base64 / URL / Unicode 编解码
│   └── app.js                  # 启动入口
├── server.mjs                  # 可选：零依赖 Node.js 本地服务与 /proxy 跨域代理
├── DevStudio启动.bat            # Windows 一键启动脚本
├── .gitignore
└── LICENSE
```

---

## 部署到 GitHub Pages

1. 将本仓库推送到你的 GitHub 公开仓库。
2. 进入仓库 **Settings → Pages**。
3. 在 **Build and deployment → Branch** 中选择 `main` 分支和 `/ (root)` 目录，点击 **Save**。
4. 等待约 1 分钟即可通过 `https://<你的用户名>.github.io/<仓库名>/` 直接访问。

---

## 扩展新工具模块

采用数据驱动的插件化注册架构（`TOOL_REGISTRY`）：
1. 在 `index.html` 的 `<main>` 中添加独立视图容器 `<section id="view-你的模块id" class="tool-view hidden h-full">`。
2. 在 `js/modules/` 下新建独立 JS 文件并在 `index.html` 引入。
3. 在 `js/core.js` 的 `TOOL_REGISTRY` 数组中追加一条注册项即可自动出现在侧边栏中。

---

## 数据安全提示

- 导出的 cURL 请求历史备份（`devstudio-curl-history-*.json`）和 Diff 文件版本库备份（`devstudio-diff-versions-*.json`）可能包含 Token、Cookie 或内部配置文件，已在 `.gitignore` 中默认忽略，请勿手动提交到公开仓库。
