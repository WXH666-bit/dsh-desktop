// 等待页只接收预加载脚本传来的状态，启动输出按纯文本显示。
(() => {
  const $ = id => document.getElementById(id);
  const boot = $('dshBoot');
  const whale = $('whale');
  const itinerary = $('itinerary');
  const steps = Array.from($('steps').children);
  let greeting;
  whale.addEventListener('click', () => {
    if (whale.classList.contains('greeting')) return;
    whale.classList.add('greeting');
    greeting = setTimeout(() => whale.classList.remove('greeting'), 900);
  });

  function showSteps(local, active, label) {
    // 探测时尚不知道是否需要本地服务，确认直连后再省略中间一步。
    steps[1].hidden = !local && active >= 2;
    itinerary.classList.toggle('direct', steps[1].hidden);
    itinerary.style.setProperty('--progress', Math.min(2, active) * 50 + '%');
    const labels = ['检测服务', '启动本地服务', '连接工作台'];
    steps.forEach((step, index) => {
      step.className = index < active ? 'hs-arrived' : index === active ? 'hs-now' : '';
      if (index === active) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      step.lastElementChild.textContent = index === active ? label : labels[index];
    });
    if (active === 3) steps[2].lastElementChild.textContent = '已连接工作台';
  }

  const bridge = window.dshBridge;
  const diagnostics = $('diagnostics');
  const choices = Array.from($('choices').querySelectorAll('button'));
  const authForm = $('authForm');
  let state;
  let local = false;

  function formatSeconds(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return seconds < 60 ? seconds + ' 秒'
      : Math.floor(seconds / 60) + ' 分 ' + String(seconds % 60).padStart(2, '0') + ' 秒';
  }

  function renderTiming() {
    if (!state || $('timing').hidden) return;
    const now = Date.now();
    const elapsed = Math.max(state.elapsedMs || 0, now - (state.phaseStartedAt || now));
    const waiting = state.phase === 'wait-ready' && state.timeoutMs > 0;
    diagnostics.hidden = !diagnostics.open && now - (state.startedAt || now) < 4000;
    $('elapsed').textContent = '本步骤已用 ' + formatSeconds(elapsed);
    $('countdown').textContent = waiting ? '超时剩余 ' + formatSeconds(state.timeoutMs - elapsed) : '';
  }

  function render(next) {
    if (!next || !next.phase) return;
    const previous = state;
    state = next;
    const { phase, text, detail } = state;
    const auth = phase === 'auth-required';
    const choose = phase === 'choose-runtime';
    const failed = phase === 'error';
    const ready = phase === 'ready';
    const notice = auth || choose || failed;
    // 已有服务会直接进入认证或就绪阶段，不应显示本地启动成功。
    if (phase === 'probe') local = false;
    else if (!notice && !ready && phase !== 'authenticate') local = true;

    boot.dataset.mood = ready ? 'ready' : failed ? 'puzzled' : 'waiting';
    $('notice').hidden = !notice;
    itinerary.hidden = notice;
    $('choices').hidden = !choose;
    $('actions').hidden = !(failed || auth);
    authForm.hidden = !auth;
    if (auth) $('authError').textContent = '';
    if (choose) choices.forEach(button => { button.disabled = false; });

    if (notice) {
      $('message').textContent = text.split('\n')[0];
      $('hint').hidden = failed || !detail;
      $('hint').textContent = failed ? '' : detail;
    } else if (ready) {
      showSteps(local, 3);
    } else if (phase === 'authenticate') {
      showSteps(local, 2, '正在认证');
    } else if (phase === 'wait-ready' || phase.startsWith('launch-')) {
      // 创建进程后仍要等待服务响应，只有进入认证或连接成功才完成这一步。
      showSteps(local, 1, '启动本地服务');
    } else if (phase === 'prepare-npx' || phase === 'install-global') {
      showSteps(local, 0, phase === 'prepare-npx' ? '准备 npx 缓存' : '安装全局 DSH');
    } else {
      showSteps(local, 0, local ? '检查运行环境' : '检测服务');
    }

    // 准备失败后主进程会立即再次请求选择。保留失败原因供用户查看。
    const prepareError = choose && previous?.phase === 'error';
    if (prepareError) {
      $('hint').hidden = false;
      $('hint').textContent = previous.text;
    }
    if (phase !== previous?.phase && notice) diagnostics.open = false;
    diagnostics.querySelector('summary').textContent = failed || prepareError ? '查看错误详情' : '启动详情';
    $('status').textContent = notice && text === $('message').textContent ? '' : text;
    $('detail').textContent = prepareError ? previous.detail : (detail || '');
    $('timing').hidden = notice || ready;
    if (notice || ready) {
      diagnostics.hidden = !(prepareError || (failed && (detail || $('status').textContent)));
    } else {
      renderTiming();
    }
    if (text !== previous?.text) $('announcement').textContent = text;
  }

  choices.forEach(button => {
    button.addEventListener('click', async () => {
      choices.forEach(item => { item.disabled = true; });
      const pending = state;
      try {
        const result = await bridge.chooseRuntime(button.dataset.choice);
        if (!result?.ok) throw new Error(result?.message || '运行方式选择失败');
        // 下一步由主进程报告，避免用较晚返回的选择结果覆盖兼容性检查。
      } catch (error) {
        if (pending === state) render({ phase: 'error', text: '运行方式选择失败', detail: error.message });
      }
    });
  });

  authForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('authSubmit');
    if (button.disabled) return;
    button.disabled = true;
    $('authError').textContent = '';
    const url = $('authUrl').value.trim();
    $('authUrl').value = '';
    try {
      const result = await bridge.authenticate(url);
      if (!result?.ok) $('authError').textContent = result?.message || '认证未完成，请使用当前服务输出的地址重试。';
    } catch {
      $('authError').textContent = '认证失败，请重试。';
    } finally {
      button.disabled = false;
    }
  });

  $('retry').addEventListener('click', async () => {
    $('authUrl').value = '';
    diagnostics.open = false;
    render({ phase: 'probe', text: '正在重新连接…', startedAt: Date.now() });
    try { await bridge.retryConnect(); }
    catch (error) { render({ phase: 'error', text: '重新连接失败', detail: error.message }); }
  });
  $('cfg').addEventListener('click', () => bridge.openConfigFolder());

  const unsubscribe = bridge.onStatus(render);
  const ticker = setInterval(renderTiming, 1000);
  window.addEventListener('pagehide', () => {
    clearInterval(ticker);
    clearTimeout(greeting);
    unsubscribe();
  }, { once: true });
})();
