/**
 * DevStudio Hub 可选本地服务（纯 Node.js 标准库，零第三方依赖）
 * ============================================================
 * 作用：
 * 1. 托管前端静态文件（固定 http://127.0.0.1:8741 入口，浏览器本地存储稳定不隔离）
 * 2. 提供 /proxy 本地跨域代理：浏览器请求 -> 本机 Node.js -> 目标接口，
 *    绕过浏览器 CORS、混合内容与受限请求头（Cookie / User-Agent / Referer）限制，
 *    使「cURL 接口调试」可直接访问内网或未开启 CORS 的服务。
 *
 * 启动方式：
 *   node server.mjs
 *   或 Windows 双击同目录下的「DevStudio启动.bat」
 *
 * 环境变量：
 *   PORT=8741   指定监听端口（默认 8741）
 *   HOST=127.0.0.1  指定监听地址（默认 127.0.0.1）
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASE_DIR = path.resolve(__dirname);

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 8741;
const PROXY_TIMEOUT_MS = 60_000;

// 逐跳头：不应透传给目标服务或客户端
const HOP_HEADERS = new Set([
  'host', 'content-length', 'connection', 'keep-alive',
  'transfer-encoding', 'upgrade', 'accept-encoding',
  'origin', 'referer', 'proxy-connection', 'te', 'trailer'
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 整理要转发给目标接口的请求头：
 * 1. 去除逐跳头（host / content-length 等，由底层按目标地址重建）
 * 2. 将浏览器发来的 X-Devstudio-Fw-<Name> 还原为真实请求头
 *    （浏览器 fetch 禁止携带 Cookie / Referer / User-Agent 等，前端通过前缀绕过）
 */
function buildForwardHeaders(rawHeaders) {
  const out = {};
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const k = rawHeaders[i];
    const v = rawHeaders[i + 1];
    const lk = k.toLowerCase();
    if (HOP_HEADERS.has(lk)) continue;
    if (lk.startsWith('x-devstudio-fw-')) {
      const restored = k.slice(15);
      if (restored) out[restored] = v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function handleEcho(req, res) {
  const body = await readRequestBody(req);
  sendJson(res, 200, {
    echo_method: req.method,
    echo_headers: buildForwardHeaders(req.rawHeaders),
    echo_body: body.toString('utf8'),
    note: '本机调试回显：这是代理最终会发给目标接口的真实请求头'
  });
}

async function handleProxy(req, res, parsedUrl) {
  let target = (parsedUrl.searchParams.get('url') || '').trim();
  if (!target) {
    sendJson(res, 400, { error: 'missing url param' });
    return;
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(target)) {
    target = `http://${target}`;
  }

  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch {
    sendJson(res, 400, { error: 'invalid url param', target });
    return;
  }

  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    sendJson(res, 400, { error: 'only http and https protocols are supported' });
    return;
  }

  const reqBody = await readRequestBody(req);
  const forwardHeaders = buildForwardHeaders(req.rawHeaders);
  if (reqBody.length > 0) {
    forwardHeaders['Content-Length'] = String(reqBody.length);
  }

  const transport = targetUrl.protocol === 'https:' ? https : http;
  const proxyReq = transport.request(
    {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method: req.method,
      headers: forwardHeaders,
      timeout: PROXY_TIMEOUT_MS
    },
    proxyRes => {
      const respChunks = [];
      proxyRes.on('data', chunk => respChunks.push(chunk));
      proxyRes.on('end', () => {
        const respBody = Buffer.concat(respChunks);
        const respHeaders = {
          'Cache-Control': 'no-store',
          'Content-Length': String(respBody.length)
        };
        for (const [k, v] of Object.entries(proxyRes.headers)) {
          const lk = k.toLowerCase();
          if (HOP_HEADERS.has(lk) || lk === 'cache-control' || v === undefined) continue;
          respHeaders[k] = v;
        }
        if (!Object.keys(respHeaders).some(k => k.toLowerCase() === 'content-type')) {
          respHeaders['Content-Type'] = 'application/octet-stream';
        }
        res.writeHead(proxyRes.statusCode || 200, proxyRes.statusMessage, respHeaders);
        res.end(req.method === 'HEAD' ? undefined : respBody);
      });
    }
  );

  proxyReq.on('timeout', () => {
    proxyReq.destroy(new Error(`Upstream timeout after ${PROXY_TIMEOUT_MS}ms`));
  });

  proxyReq.on('error', err => {
    if (res.headersSent) return;
    sendJson(res, 502, {
      proxy_error: err.message || String(err),
      hint: '本机服务无法连接目标接口（网络不通、地址错误、证书异常或超时）'
    });
  });

  if (reqBody.length > 0 && req.method !== 'GET' && req.method !== 'HEAD') {
    proxyReq.write(reqBody);
  }
  proxyReq.end();
}

async function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }

  let relPath = pathname === '/' || pathname === '/devstudio_hub.html' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    sendJson(res, 400, { error: 'invalid path' });
    return;
  }

  // 禁止访问隐藏文件（如 .git / .gitignore）与服务端脚本本身
  const normalized = path.posix.normalize(relPath).replace(/^\/+/, '');
  if (!normalized || normalized.startsWith('..') || normalized.startsWith('.') || normalized.includes('/.') || normalized === 'server.mjs') {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const fullPath = path.resolve(BASE_DIR, normalized);
  if (!fullPath.startsWith(BASE_DIR + path.sep) && fullPath !== BASE_DIR) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }

  try {
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    const content = await fs.readFile(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': String(content.length),
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/proxy-health' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, { ok: true, proxy: true, runtime: 'node' });
      return;
    }
    if (pathname === '/proxy') {
      await handleProxy(req, res, parsedUrl);
      return;
    }
    if (pathname === '/echo') {
      await handleEcho(req, res);
      return;
    }
    await handleStatic(req, res, pathname);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'internal server error' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[DevStudio Hub] 服务已启动: http://${HOST}:${PORT}/`);
  console.log('[DevStudio Hub] 本地跨域代理已启用 (/proxy)，内网接口可直连，无 CORS 限制');
  console.log('[DevStudio Hub] 按 Ctrl+C 或关闭本窗口即停止服务');
});
