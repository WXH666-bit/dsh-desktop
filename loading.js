/** 等待页脚本；只通过 textContent 写入主进程状态，避免把 stderr 当 HTML。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const phaseEl = $('phase');
  const percentEl = $('percent');
  const progressEl = $('progress');
  const fillEl = $('progressFill');
  const statusEl = $('status');
  const detailEl = $('detail');
  const elapsedEl = $('elapsed');
  const countdownEl = $('countdown');
  const choicesEl = $('choices');
  const actionsEl = $('actions');
  const authForm = $('authForm');
  const choiceButtons = Array.from(document.querySelectorAll('[data-choice]'));
  const phaseLabels = {
    probe: 'PROBE',
    'detect-proxy': 'DETECT PROXY',
    'detect-managed': 'DETECT CACHE',
    'detect-global': 'DETECT GLOBAL',
    'choose-runtime': 'CHOOSE RUNTIME',
    'install-global': 'INSTALL GLOBAL',
    'prepare-npx': 'PREPARE NPX',
    'launch-managed': 'LAUNCH',
    'launch-global': 'LAUNCH GLOBAL',
    'launch-npx': 'LAUNCH NPX',
    'launch-custom': 'LAUNCH CUSTOM',
    'wait-ready': 'WAIT READY',
    'auth-required': 'AUTHENTICATION',
    authenticate: 'AUTHENTICATING',
    ready: 'READY',
    error: 'ERROR'
  };
  let state = null;
  let ticker = null;
  let initialTimer = null;
  let choosing = false;

  function formatSeconds(ms) {
    const seconds = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes} 分 ${String(seconds % 60).padStart(2, '0')} 秒`;
  }

  function setBodyState(next) {
    document.body.classList.toggle('error', next.kind === 'error' || next.phase === 'error');
    document.body.classList.toggle('choose', next.phase === 'choose-runtime');
  }

  function renderTiming() {
    if (!state) return;
    const now = Date.now();
    const phaseStarted = Number.isFinite(state.phaseStartedAt) ? state.phaseStartedAt : now;
    const elapsed = Math.max(Number(state.elapsedMs || 0), now - phaseStarted);
    elapsedEl.textContent = `已用 ${formatSeconds(elapsed)}`;
    if (state.timeoutMs > 0 && state.phase === 'wait-ready') {
      const left = Math.max(0, state.timeoutMs - elapsed);
      countdownEl.textContent = left > 0 ? `超时倒计时 ${formatSeconds(left)}` : '即将超时';
    } else {
      countdownEl.textContent = '';
    }
  }

  function render(next) {
    if (!next || typeof next !== 'object') return;
    state = next;
    if (initialTimer) { window.clearTimeout(initialTimer); initialTimer = null; }
    const phase = String(next.phase || (next.kind === 'error' ? 'error' : 'probe'));
    if (phase === 'choose-runtime') {
      // A failed prepare returns to the same waiter. Re-arm both choices and
      // hide stale error actions before rendering the chooser again.
      choosing = false;
      choiceButtons.forEach((item) => { item.disabled = false; });
    }
    const determinate = Number.isFinite(next.progress) && !next.indeterminate;
    const progress = determinate ? Math.max(0, Math.min(100, Number(next.progress))) : null;
    phaseEl.textContent = phaseLabels[phase] || phase.toUpperCase();
    statusEl.textContent = String(next.text || '正在处理…');
    detailEl.textContent = String(next.detail || '');
    percentEl.textContent = progress === null ? '处理中' : `${Math.round(progress)}%`;
    progressEl.classList.toggle('indeterminate', progress === null);
    if (progress !== null) {
      fillEl.style.width = `${progress}%`;
      progressEl.setAttribute('aria-valuenow', String(Math.round(progress)));
      progressEl.setAttribute('aria-valuetext', `${Math.round(progress)}%`);
    } else {
      fillEl.style.width = '';
      progressEl.removeAttribute('aria-valuenow');
      progressEl.setAttribute('aria-valuetext', '处理中');
    }
    setBodyState(next);
    authForm.hidden = phase !== 'auth-required';
    const showChoices = phase === 'choose-runtime' && !choosing;
    choicesEl.style.display = showChoices ? 'grid' : '';
    actionsEl.style.display = phase === 'choose-runtime' ? 'none' : (next.kind === 'error' || phase === 'error' ? 'flex' : '');
    renderTiming();
  }

  choiceButtons.forEach((button) => {
    button.addEventListener('click', async () => {
      if (choosing || !window.dshBridge || typeof window.dshBridge.chooseRuntime !== 'function') return;
      choosing = true;
      choiceButtons.forEach((item) => { item.disabled = true; });
      const choice = button.dataset.choice;
      try {
        const result = await window.dshBridge.chooseRuntime(choice);
        if (!result || result.ok !== true) throw new Error(result && result.message ? result.message : '运行时选择未生效');
        if (state) render({ ...state, phase: choice === 'global' ? 'install-global' : 'prepare-npx', kind: 'loading', text: choice === 'global' ? '正在安装全局 DSH…' : '正在准备固定 npx 版本…', detail: '', progress: null, indeterminate: true });
      } catch (error) {
        choosing = false;
        choiceButtons.forEach((item) => { item.disabled = false; });
        if (state) render({ ...state, kind: 'error', phase: 'error', text: '运行时选择失败', detail: error && error.message ? error.message : String(error), progress: null, indeterminate: true });
      }
    });
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('authSubmit');
    if (button.disabled) return;
    button.disabled = true;
    $('authError').textContent = '';
    const url = $('authUrl').value.trim();
    $('authUrl').value = '';
    try {
      const result = await window.dshBridge.authenticate(url);
      if (!result?.ok) $('authError').textContent = result?.message || '认证未完成，请使用当前服务输出的地址重试。';
    } catch { $('authError').textContent = '认证失败，请重试。'; }
    finally { button.disabled = false; }
  });

  $('retry').addEventListener('click', () => {
    if (!window.dshBridge) return;
    choosing = false;
    choiceButtons.forEach((item) => { item.disabled = false; });
    document.body.classList.remove('error', 'choose');
    render({ kind: 'loading', phase: 'probe', progress: 5, indeterminate: false, text: '正在重新连接…', detail: '', startedAt: Date.now(), phaseStartedAt: Date.now(), elapsedMs: 0, timeoutMs: 0 });
    void window.dshBridge.retryConnect();
  });
  $('cfg').addEventListener('click', () => { if (window.dshBridge) void window.dshBridge.openConfigFolder(); });

  if (window.dshBridge && typeof window.dshBridge.onStatus === 'function') {
    window.dshBridge.onStatus(render);
  }
  initialTimer = window.setTimeout(() => {
    if (!state) render({ kind: 'loading', phase: 'probe', progress: 5, indeterminate: false, text: '正在连接启动服务…', detail: '等待主进程状态', startedAt: Date.now(), phaseStartedAt: Date.now(), elapsedMs: 0, timeoutMs: 0 });
  }, 1800);
  ticker = window.setInterval(renderTiming, 250);
  window.addEventListener('unload', () => {
    if (ticker) window.clearInterval(ticker);
    if (initialTimer) window.clearTimeout(initialTimer);
  });
})();
