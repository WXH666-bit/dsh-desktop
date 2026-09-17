'use strict';
const { net } = require('electron');

// Electron Session.fetch does not support manual redirects. net.request lets
// us stop at the authentication response while retaining the session cookie.
function sessionRequest(session, url, options = {}) {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, session, useSessionCookies: true, redirect: 'manual' });
    let settled = false;
    const finish = (error, response) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(response);
    };
    const abort = () => { finish(new Error('请求已取消')); request.abort(); };
    const makeResponse = (status, headers, body = '') => {
      const normalized = new Headers();
      for (const [key, value] of Object.entries(headers)) {
        for (const item of Array.isArray(value) ? value : [value]) normalized.append(key, item);
      }
      return new Response([204, 205, 304].includes(status) ? null : body, { status, headers: normalized });
    };
    request.on('redirect', (status, _method, _url, headers) => {
      finish(null, makeResponse(status, headers));
      request.abort();
    });
    request.on('response', (response) => {
      const chunks = [];
      let length = 0;
      response.on('data', (chunk) => {
        chunks.push(chunk.subarray(0, Math.max(0, 65536 - length)));
        length += chunk.length;
        if (length >= 65536) {
          finish(null, makeResponse(response.statusCode, response.headers, Buffer.concat(chunks)));
          request.abort();
        }
      });
      response.on('end', () => finish(null, makeResponse(response.statusCode, response.headers, Buffer.concat(chunks))));
      response.on('error', (error) => finish(error));
    });
    request.on('error', (error) => finish(error));
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) return abort();
    request.setHeader('Cache-Control', 'no-cache');
    request.end();
  });
}
module.exports = { sessionRequest };
