'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { cleanTargetUrl, validateAuthUrl, createLaunchUrlCollector, classifyResponse, probeServer, exchangeAuthUrl } = require('../connection-helpers');
const { maskSensitiveText } = require('../runtime-helpers');

const target = 'http://127.0.0.1:3080/';
test('authentication URLs are confined to the target origin and startup path', () => {
  assert.equal(validateAuthUrl(`${target}?token=abc`, target), `${target}?token=abc`);
  for (const value of ['http://evil.test/?token=x', 'http://localhost:3080/?token=x', `${target}?token=`, `${target}?token=a&token=b`, `${target}plugin?token=x`, 'file:///tmp/?token=x', 'http://user:pass@127.0.0.1:3080/?token=x']) {
    assert.equal(validateAuthUrl(value, target), '', value);
  }
  assert.equal(cleanTargetUrl(`${target}?token=secret&workspace=a#x`), `${target}?workspace=a`);
});

test('startup URL collector handles split tokens, ANSI output and both line endings', () => {
  const found = [];
  const collect = createLaunchUrlCollector(target, (url) => found.push(url));
  collect('\x1b[32mdsh web: http://127.0.0.1:3080/?tok');
  collect('en=sec');
  assert.equal(found.length, 0);
  collect('ret\x1b[0m\r\n');
  collect('plugin: http://127.0.0.1:3080/?token=bad\ndsh web: http://evil.test/?token=bad\n');
  assert.deepEqual(found, [`${target}?token=secret`]);
  assert.equal(maskSensitiveText(found[0]), `${target}?token=[REDACTED]`);
});

test('HTTP status alone never establishes DSH readiness', () => {
  assert.equal(classifyResponse(401, 'dsh web authentication required; reopen the URL printed by dsh web.'), 'auth-required');
  assert.equal(classifyResponse(401, 'other service'), 'unexpected');
  assert.equal(classifyResponse(200, '<title>DeepSeek Harness</title>'), 'ready');
  assert.equal(classifyResponse(200, '<title>DS Harness</title>'), 'ready');
  for (const status of [200, 302, 404, 500]) assert.equal(classifyResponse(status, 'other service'), 'unexpected');
});

test('DSH 0.3 sign-in requires the DSH pairing element and login card on a 401', () => {
  const card = '<section id="auth-card" class="card"><form id="token-form"></form>';
  const pairing = '<dsh-device-pairing></dsh-device-pairing>';
  const login = '<title>Connect to this Host</title>' + card + pairing + '</section>';
  assert.equal(classifyResponse(401, login), 'auth-required');
  assert.equal(classifyResponse(401, card + pairing), 'auth-required');
  assert.equal(classifyResponse(401, card + '<script>customElements.get("dsh-device-pairing")</script>'), 'unexpected');
  assert.equal(classifyResponse(401, '<title>Connect to this Host</title>' + pairing), 'unexpected');
  for (const code of [200, 403, 503]) assert.equal(classifyResponse(code, login), 'unexpected');
});

test('probes strip credentials; explicit exchange does not follow redirects', async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url.includes('token=')) {
      res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-test=ok; HttpOnly; SameSite=Strict; Path=/' });
      res.end();
    } else {
      res.writeHead(401);
      res.end('dsh web authentication required; reopen the URL printed by dsh web.');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/`;
  try {
    assert.equal((await probeServer(fetch, `${base}?token=secret`)).state, 'auth-required');
    assert.deepEqual(requests, ['/']);
    await exchangeAuthUrl(fetch, `${base}?token=secret`, base);
    assert.deepEqual(requests, ['/', '/?token=secret']);
    await assert.rejects(exchangeAuthUrl(fetch, 'http://evil.test/?token=x', base));
    assert.equal(requests.length, 2);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('readiness redirects stay same-origin and never consume a token', async () => {
  for (const location of ['http://evil.test/', '/?token=secret', 'http://user:pass@127.0.0.1:3080/']) {
    let calls = 0;
    const result = await probeServer(async () => { calls++; return new Response(null, { status: 302, headers: { location } }); }, target);
    assert.equal(result.state, 'unexpected');
    assert.equal(calls, 1);
  }
  const visited = [];
  const result = await probeServer(async (url) => {
    visited.push(url);
    return visited.length === 1 ? new Response(null, { status: 302, headers: { location: '/index.html' } }) : new Response('<title>DeepSeek Harness</title>');
  }, target);
  assert.equal(result.state, 'ready');
  assert.deepEqual(visited, [target, `${target}index.html`]);
});
