'use strict';

// Never send a startup credential during a readiness probe.
function cleanTargetUrl(value) {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('目标地址必须是无用户名密码的 HTTP(S) 地址');
  url.searchParams.delete('token');
  url.hash = '';
  return url.href;
}

function validateAuthUrl(value, target) {
  try {
    if (typeof value !== 'string' || value.length > 8192) return '';
    const url = new URL(value.trim());
    const expected = new URL(cleanTargetUrl(target));
    if (url.origin !== expected.origin || url.username || url.password || url.hash) return '';
    if (url.pathname !== '/' && url.pathname !== expected.pathname) return '';
    const tokens = url.searchParams.getAll('token');
    return tokens.length === 1 && tokens[0].trim() ? url.href : '';
  } catch { return ''; }
}

// Buffer complete lines, including UTF-8/chunk boundaries; only consume DSH's
// labelled startup announcement, never an arbitrary URL in plugin output.
function createLaunchUrlCollector(target, onUrl) {
  let pending = '';
  return (chunk, flush = false) => {
    pending = (pending + String(chunk)).replace(/\x1b\[[0-9;]*m/g, '');
    const lines = pending.split(/\r?\n/);
    pending = flush ? '' : lines.pop();
    for (const line of lines) {
      const match = line.match(/^\s*dsh web:\s*(https?:\/\/\S+)\s*$/i);
      const valid = match && validateAuthUrl(match[1], target);
      if (valid) onUrl(valid);
    }
    if (pending.length > 16384) pending = '';
  };
}

function classifyResponse(status, body) {
  if (status === 401) {
    // DSH 0.3 serves a sign-in page at the root. Match its markup, not
    // translated text or a generic token form from an unrelated service.
    const loginPage = /<section\b[^>]*\sid=["']auth-card["']/i.test(body)
      && /<dsh-device-pairing[\s>]/i.test(body);
    if (loginPage || /dsh web authentication required/i.test(body)) return 'auth-required';
  }
  if (status >= 200 && status < 300 && /(?:<title[^>]*>[^<]*(?:DS Harness|DeepSeek|\bDSH\b)|data-ds-dark-theme)/i.test(body)) return 'ready';
  return 'unexpected';
}

async function probeServer(fetcher, target, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let responded = false;
  try {
    let current = cleanTargetUrl(target);
    let response;
    for (let redirects = 0; redirects <= 5; redirects++) {
      response = await fetcher(current, {
        signal: controller.signal, redirect: 'manual', credentials: 'include', cache: 'no-store'
      });
      responded = true;
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      const next = location && new URL(location, current);
      await response.body?.cancel();
      if (!next || next.origin !== new URL(target).origin || next.username || next.password
        || next.searchParams.has('token') || redirects === 5) return { state: 'unexpected', status: response.status };
      current = next.href;
    }
    // Bound response memory, including services accidentally using the port.
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let body = '';
    if (reader) {
      try {
        while (body.length < 65536) {
          const { done, value } = await reader.read();
          if (done) break;
          body += decoder.decode(value, { stream: true });
        }
      } finally { await reader.cancel().catch(() => {}); }
    }
    return { state: classifyResponse(response.status, body), status: response.status };
  } catch {
    return { state: responded ? 'unexpected' : 'offline', status: 0 };
  } finally { clearTimeout(timer); }
}

async function exchangeAuthUrl(fetcher, value, target) {
  const url = validateAuthUrl(value, target);
  if (!url) throw new Error('认证地址必须与配置的目标地址同源，并包含有效的 token');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    // The Electron adapter stores the HttpOnly cookie in the window's session.
    // Do not follow redirects: a service must not forward credentials elsewhere.
    const response = await fetcher(url, { signal: controller.signal, redirect: 'manual', credentials: 'include', cache: 'no-store' });
    await response.body?.cancel();
    if (response.status !== 303 || new URL(response.headers.get('location') || '', url).origin !== new URL(url).origin) {
      throw new Error('认证地址无效或已失效，请使用当前 DSH 服务输出的地址');
    }
  } catch {
    throw new Error('未能完成认证，请确认地址来自当前 DSH 服务后重试');
  } finally { clearTimeout(timer); }
}

module.exports = { cleanTargetUrl, validateAuthUrl, createLaunchUrlCollector, classifyResponse, probeServer, exchangeAuthUrl };
