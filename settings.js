// 设置窗口只通过 settings-preload.js 与主进程通信。
(() => {
  const $ = (id) => document.getElementById(id);
  const bridge = window.dshBridge;
  const main = document.querySelector('main');
  const dialog = $('confirmUpdate');
  const log = $('updateLog');
  const updateButton = $('btnUpdate');
  const mode = $('serverMode');

  function note(el, text = '', error = false) {
    el.textContent = text;
    el.hidden = !text;
    el.classList.toggle('error', error);
  }

  // 默认跟随主界面。手动切换仅影响当前设置窗口。
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  let dark;
  function appearance(scheme) {
    document.body.style.colorScheme = scheme || '';
    dark = scheme ? scheme === 'dark' : systemTheme.matches;
    const button = $('appearance');
    button.title = dark ? '切换至浅色外观' : '切换至深色外观';
    button.setAttribute('aria-label', button.title);
    button.querySelector('.sun').toggleAttribute('hidden', !dark);
    button.querySelector('.moon').toggleAttribute('hidden', dark);
  }
  appearance();
  systemTheme.addEventListener('change', () => appearance());
  $('appearance').onclick = () => appearance(dark ? 'light' : 'dark');
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.addEventListener('pointermove', (event) => {
      document.body.style.setProperty('--spot', Math.round(100 * event.clientX / innerWidth) + '%');
    });
  }
  $('closeWindow').onclick = () => window.close();
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !dialog.open) {
      if ($('overview').hidden) closeEditor();
      else window.close();
    } else if ((event.ctrlKey || event.metaKey) && event.key === 'w') {
      window.close();
    }
  });
  $('modeHelp').onclick = () => {
    const desc = $('serverModeDesc');
    desc.hidden = !desc.hidden;
    $('modeHelp').setAttribute('aria-expanded', String(!desc.hidden));
  };

  let settings;
  let initialMode;
  let connectionSource;
  let connectionVersion;
  const sources = { global: '全局 dsh', npx: 'npx 缓存', custom: '自定义服务', existing: '已有服务' };

  function select(el, value) {
    if (el === $('loginItem')) {
      el.checked = value;
      return;
    }
    el.querySelectorAll('button').forEach((button, index) => {
      const active = button.dataset.v === value;
      button.setAttribute('aria-pressed', String(active));
      if (active) el.style.setProperty('--index', index);
    });
  }

  async function readSettings() {
    const result = await bridge.getSettings();
    if (!result?.ok || !result.settings) throw new Error(result?.message || '无法读取设置');
    return result;
  }

  async function loadSettings() {
    const result = await readSettings();
    settings = result.settings;
    settings.loginItem = result.loginItemActual ?? settings.loginItem;
    initialMode = settings.serverMode;
    connectionSource = result.connectionSource;
    connectionVersion = result.connectionVersion;
    const source = sources[connectionSource];
    note($('connectionSource'), source && ('已连接 ' + source + (connectionVersion ? '  ' + connectionVersion : '')));
    for (const el of [$('loginItem'), $('closeAction'), mode]) {
      select(el, settings[el.id]);
      el.disabled = false;
    }
    renderNetwork();
    $('editProxy').disabled = $('editRegistry').disabled = false;
    await detectDsh();
  }

  async function changeSetting(el, value) {
    if (settings[el.id] === value) return;
    el.disabled = true;
    el.classList.add('changed');
    select(el, value);
    note($('settingsError'));
    if (el === mode) {
      detectGeneration++;
      updateButton.hidden = $('retryDetection').hidden = true;
    }
    try {
      const result = await bridge.setSettings({ [el.id]: value });
      if (!result?.ok) throw new Error(result?.message || '保存设置失败');
      settings[el.id] = value;
      if (el === mode) {
        $('restartNotice').hidden = value === initialMode;
        log.hidden = true;
      }
    } catch (error) {
      select(el, settings[el.id]);
      note($('settingsError'), error.message, true);
    } finally {
      el.disabled = false;
      if (el === mode) void detectDsh();
    }
  }

  $('loginItem').onchange = (event) => changeSetting(event.target, event.target.checked);
  for (const el of [$('closeAction'), mode]) {
    el.querySelectorAll('button').forEach((button) => {
      button.onclick = () => changeSetting(el, button.dataset.v);
    });
  }

  // 本地检测可能在用户切换启动方式之后才返回。已连接的版本不能用本地安装版本替代。
  let detectGeneration = 0;
  let updateTarget;
  async function detectDsh() {
    const generation = ++detectGeneration;
    const status = $('dshStatus');
    status.classList.remove('available');
    note(status, '正在检测本地 DSH…');
    updateTarget = '';
    updateButton.hidden = $('retryDetection').hidden = true;
    try {
      const result = await bridge.detectDsh();
      if (generation !== detectGeneration) return;
      const { source, version, target, found, canUpdate } = result;
      if (result.busy) {
        note(status, result.message || result.detail);
        $('retryDetection').hidden = false;
      } else if (source === 'custom') {
        const label = found ? '自定义 DSH' + (version ? ' ' + version : '') : '自定义命令不可用';
        note(status, label + '，' + (found ? '需自行更新' : result.detail), !found);
      } else if (!found) {
        const missing = { global: '未找到全局 dsh', npx: '未找到 npx 缓存' };
        note(status, (missing[target] || '未找到本地 DSH') + '，启动时可选择安装。');
      } else {
        const same = source === connectionSource && version === connectionVersion;
        const label = sources[source] + (version ? '  ' + version : '');
        note(status, same ? '' : (connectionSource ? '本地可用 ' : '已安装 ') + label);
        status.classList.toggle('available', !connectionSource);
        if (canUpdate && (source === 'global' || source === 'npx')
            && (settings.serverMode === 'auto' || settings.serverMode === source)) {
          updateTarget = source;
          updateButton.hidden = false;
        }
      }
    } catch (error) {
      if (generation !== detectGeneration) return;
      note(status, '检测失败，' + error.message, true);
      $('retryDetection').hidden = false;
    }
  }
  $('retryDetection').onclick = detectDsh;

  updateButton.onclick = () => {
    const global = updateTarget === 'global';
    $('confirmTitle').textContent = global ? '更新全局 DSH？' : '更新 npx 缓存？';
    $('confirmMessage').textContent = global
      ? '将通过 npm 更新全局 dsh，其他使用它的程序也会受到影响。重启应用后生效。'
      : '将下载并验证新版 DSH，随后切换 npx 缓存版本。重启应用后生效。';
    dialog.showModal();
  };
  $('cancelUpdate').onclick = () => dialog.close();
  $('acceptUpdate').onclick = async () => {
    dialog.close();
    mode.disabled = updateButton.disabled = true;
    updateButton.textContent = '更新中…';
    log.hidden = false;
    log.textContent = '正在检查 DSH 与 Node.js 的兼容性…\n';
    log.scrollIntoView({ block: 'nearest' });
    try {
      const result = await bridge.startDshUpdate(updateTarget);
      if (!result?.started) throw new Error(result?.message || '操作被拒绝');
    } catch (error) {
      if (updateButton.disabled) {
        log.textContent = '未开始更新。\n' + error.message;
        finishDshUpdate();
      }
    }
  };

  function finishDshUpdate() {
    mode.disabled = updateButton.disabled = false;
    updateButton.textContent = '更新 DSH';
    void detectDsh();
  }
  function appendLog(chunk) {
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 8;
    log.append(chunk);
    if (atEnd) log.scrollTop = log.scrollHeight;
  }
  bridge.onUpdateLog(appendLog);
  bridge.onUpdateDone((result) => {
    appendLog(result.ok ? '\n✓ ' + (result.msg || '更新完成') : '\n✗ 更新失败，' + result.msg);
    finishDshUpdate();
  });

  // 桌面应用更新。先订阅，再让主进程重放当前进度。
  const check = $('btnCheckUpdate');
  const install = $('btnInstallUpdate');
  const appNotice = $('appUpdateCapability');
  let appInfo;
  let appStatus = {};

  function formatSize(bytes) {
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round(bytes / 1024) + ' KB';
  }

  function renderAppUpdate(status) {
    appStatus = status;
    if (!appInfo) return;
    const { state, version, percent, transferred, total } = status;
    const supported = appInfo.updateSupported;
    const downloading = supported && state === 'downloading';
    const ready = supported && (state === 'downloaded' || status.retryableInstall || status.restartRequired);
    const current = appInfo.version ? 'v' + appInfo.version : '';
    const labels = { checking: '检查中…', available: '下载更新', downloading: '下载中…' };
    appNotice.parentElement.classList.toggle('unsupported', !supported);
    check.textContent = labels[state] || '检查更新';
    check.hidden = !supported || !!ready;
    check.disabled = check.hidden || state === 'checking' || downloading;
    install.hidden = !ready;
    install.disabled = !ready || !!status.restartRequired;
    $('appVersion').textContent = current;
    $('updateProgressWrap').hidden = !downloading;
    if (!supported) {
      note(appNotice, appInfo.updateReason || '当前版本不支持自动更新');
      return;
    }
    note(appNotice, status.message, state === 'error');
    if (state === 'available' || state === 'downloaded') {
      $('appVersion').textContent = 'v' + version + (state === 'available' ? ' 可用' : ' 已就绪');
    } else if (state === 'not-available') {
      $('appVersion').textContent = current + ' · 已是最新';
    } else if (downloading) {
      const bar = $('updateProgressBar');
      if (Number.isFinite(percent)) bar.value = percent;
      else bar.removeAttribute('value');
      $('updateProgressText').textContent = [
        Number.isFinite(percent) ? Math.round(percent) + '%' : '',
        total ? formatSize(transferred || 0) + ' / ' + formatSize(total) : ''
      ].filter(Boolean).join('  ·  ');
    }
  }

  async function loadAppUpdate() {
    bridge.onUpdateStatus(renderAppUpdate);
    try {
      await bridge.setUpdateWindow();
      appInfo = await bridge.getAppVersion();
    } catch (error) {
      appInfo = { updateSupported: false, updateReason: error.message };
    }
    renderAppUpdate(appStatus);
  }

  async function runAppUpdate(action) {
    const installing = action === 'installAppUpdate';
    if (installing) install.disabled = true;
    else renderAppUpdate({ state: action === 'downloadAppUpdate' ? 'downloading' : 'checking' });
    try {
      const result = await bridge[action]();
      if (!result?.ok) {
        if (result?.updateSupported === false) appInfo = { ...appInfo, ...result };
        renderAppUpdate({ ...result, state: 'error', message: result?.message || '应用更新失败' });
      } else if (installing) {
        note(appNotice, '正在重启并安装更新…');
      }
    } catch (error) {
      renderAppUpdate({ state: 'error', message: error.message, retryableInstall: installing });
    }
  }
  check.onclick = () => runAppUpdate(appStatus.state === 'available' ? 'downloadAppUpdate' : 'checkAppUpdate');
  install.onclick = () => runAppUpdate('installAppUpdate');

  // 网络设置只在编辑时显示完整地址。首页不显示代理凭据。
  const detectProxy = $('btnProxyDetect');
  const proxyInput = $('proxyInput');
  let editor;
  let probeGeneration = 0;

  function renderNetwork() {
    $('proxySummary').textContent = settings.proxy ? new URL(settings.proxy).host : '自动检测';
    $('npmRegistrySummary').textContent = new URL(settings.npmRegistry).host;
  }

  function closeEditor() {
    if ($('back').disabled) return;
    probeGeneration++;
    editor.form.hidden = true;
    $('overview').hidden = $('appIcon').hidden = false;
    $('back').hidden = true;
    document.querySelector('h1').textContent = document.title;
    editor.button.focus();
    editor = null;
  }
  $('back').onclick = closeEditor;

  function setupEditor(key, form, button) {
    const input = $(key + 'Input');
    const status = $(key + 'Status');
    button.disabled = true;
    button.onclick = () => {
      editor = { form, button };
      $('overview').hidden = $('appIcon').hidden = true;
      $('back').hidden = form.hidden = false;
      document.querySelector('h1').textContent = '网络设置';
      input.value = settings[key];
      note(status);
      detectProxy.disabled = false;
      main.scrollTop = 0;
      input.focus();
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (input.disabled) return;
      probeGeneration++;
      const submit = form.querySelector('[type=submit]');
      input.disabled = submit.disabled = detectProxy.disabled = $('back').disabled = true;
      note(status, '保存中…');
      let success = false;
      try {
        const result = await bridge.setSettings({ [key]: input.value.trim() });
        if (result?.ok || result?.saved) {
          // 主进程会把空镜像地址还原为默认值。
          settings[key] = (await readSettings()).settings[key];
          renderNetwork();
        }
        if (!result?.ok) throw new Error(result?.message || '网络设置保存失败');
        success = true;
      } catch (error) {
        note(status, error.message, true);
      } finally {
        input.disabled = submit.disabled = detectProxy.disabled = $('back').disabled = false;
      }
      if (success) closeEditor();
      else input.focus();
    };
  }

  setupEditor('proxy', $('proxyForm'), $('editProxy'));
  setupEditor('npmRegistry', $('registryForm'), $('editRegistry'));

  detectProxy.onclick = async () => {
    const status = $('proxyStatus');
    const generation = ++probeGeneration;
    note(status, '正在检测代理…');
    detectProxy.disabled = true;
    try {
      const result = await bridge.detectProxy(true);
      if (generation !== probeGeneration) return;
      if (result.usable) {
        const empty = !proxyInput.value.trim();
        if (empty) proxyInput.value = result.proxy;
        note(status, '检测到 ' + new URL(result.proxy).host + (empty ? '，保存后使用。' : '，已保留输入的地址。'));
      } else {
        note(status, result.source || '未检测到可用代理');
      }
    } catch (error) {
      if (generation === probeGeneration) note(status, error.message, true);
    } finally {
      if (generation === probeGeneration) detectProxy.disabled = false;
    }
  };

  void loadAppUpdate();
  loadSettings().catch((error) => {
    note($('settingsError'), error.message, true);
    note($('dshStatus'), '设置不可用');
  });
})();
