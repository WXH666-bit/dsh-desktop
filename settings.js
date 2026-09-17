/**
 * 设置页脚本（外部文件，符合 CSP）
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const elLogin = $('loginItem');
  const elClose = $('closeAction');
  const elMode = $('serverMode');
  const elModeDesc = $('serverModeDesc');
  const elDshStatus = $('dshStatus');
  const elUpdateRow = $('updateRow');
  const btnUpdate = $('btnUpdate');
  const elLog = $('updateLog');

  let currentMode = 'auto';
  let dshFound = false;
  let dshTarget = 'auto';
  let dshSource = '';
  let dshVersion = '';
  let dshCanUpdate = false;
  let dshDetail = '';
  let detectGeneration = 0;
  let proxyInput = null;
  let proxyStatus = null;
  let npmRegistryInput = null;
  let npmRegistryStatus = null;

  function segSelect(container, value) {
    container.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('active', b.dataset.v === value)
    );
  }

  function showSettingsError(message) {
    const text = message || '设置服务不可用';
    elDshStatus.textContent = `设置失败：${text}`;
    elDshStatus.className = 'status bad';
  }

  async function loadSettingsIntoUi() {
    const response = await window.dshBridge.getSettings();
    if (!response || response.ok === false || !response.settings) {
      throw new Error(response?.message || '设置数据格式无效');
    }
    const { settings, loginItemActual } = response;
    const sourceNames = { existing: '已有服务（未由本应用启动）', global: '本应用启动的全局 DSH', npx: '本应用启动的固定 npx 缓存', custom: '本应用使用自定义命令启动' };
    $('connectionSource').textContent = `当前连接来源：${sourceNames[response.connectionSource] || '尚未连接'}`;
    elLogin.checked = loginItemActual !== undefined ? !!loginItemActual : !!settings.loginItem;
    currentMode = settings.serverMode === 'global' || settings.serverMode === 'npx' ? settings.serverMode : 'auto';
    segSelect(elClose, settings.closeAction === 'tray' ? 'tray' : 'exit');
    refreshModeUi();
    if (proxyInput) {
      proxyInput.value = settings.proxy || '';
      if (proxyStatus) {
        proxyStatus.textContent = settings.proxy ? '已配置手动代理' : '自动检测模式';
        proxyStatus.className = 'status';
      }
    }
    if (npmRegistryInput) {
      npmRegistryInput.value = settings.npmRegistry || 'https://registry.npmmirror.com';
      if (npmRegistryStatus) {
        npmRegistryStatus.textContent = '已加载';
        npmRegistryStatus.className = 'status';
      }
    }
    return response;
  }

  async function persistSetting(patch, rollback) {
    try {
      const result = await window.dshBridge.setSettings(patch);
      if (!result || result.ok !== true) {
        throw new Error(result?.message || '设置保存失败');
      }
      return true;
    } catch (error) {
      if (typeof rollback === 'function') rollback();
      // Re-read the main-process value so a failed save cannot leave a false
      // success state in the renderer (the fallback keeps the prior selection
      // visible if even that read fails).
      try { await loadSettingsIntoUi(); } catch { /* preserve rollback */ }
      showSettingsError(error?.message || '设置保存失败');
      return false;
    }
  }

  async function detectDsh() {
    const generation = ++detectGeneration;
    elDshStatus.textContent = '检测中…';
    elDshStatus.className = 'status';
    try {
      const r = await window.dshBridge.detectDsh();
      if (generation !== detectGeneration) return;
      if (r?.busy) {
        dshFound = false;
        dshTarget = currentMode;
        dshSource = '';
        dshVersion = '';
        dshCanUpdate = false;
        dshDetail = r.message || r.detail || '当前操作进行中';
        elDshStatus.textContent = dshDetail;
        elDshStatus.className = 'status';
        refreshModeUi();
        return;
      }
      dshTarget = r?.target === 'global' || r?.target === 'npx' || r?.target === 'custom' ? r.target : 'auto';
      dshSource = r?.source === 'global' || r?.source === 'npx' || r?.source === 'custom' ? r.source : '';
      dshVersion = r?.version || '';
      dshFound = !!r?.found;
      dshCanUpdate = !!r?.canUpdate;
      dshDetail = r?.detail || '';
      if (dshFound) {
        const sourceText = dshSource === 'npx' ? 'npx 缓存' : dshSource === 'custom' ? '自定义命令' : '全局 dsh';
        elDshStatus.textContent = dshVersion ? `已安装 ${dshVersion}（${sourceText}）` : `已安装（${sourceText}）`;
        elDshStatus.className = 'status ok';
      } else {
        elDshStatus.textContent = dshSource === 'custom'
          ? `自定义 DSH 不可用${dshDetail ? `：${dshDetail}` : ''}`
          : dshTarget === 'npx' ? '未检测到 npx 缓存' : '未检测到可用 DSH';
        elDshStatus.className = 'status bad';
      }
    } catch (e) {
      if (generation !== detectGeneration) return;
      dshFound = false;
      dshTarget = currentMode;
      dshSource = '';
      dshVersion = '';
      dshCanUpdate = false;
      dshDetail = '';
      elDshStatus.textContent = '检测失败';
      elDshStatus.className = 'status bad';
    }
    refreshModeUi();
  }

  function refreshModeUi() {
    segSelect(elMode, currentMode);
    if (currentMode === 'global') {
      elModeDesc.textContent = dshSource === 'global' && dshFound
        ? '启动时使用已验证的全局 dsh web'
        : '未检测到全局 dsh；启动页会提供一次性全局安装选项';
      elUpdateRow.style.display = dshCanUpdate && dshSource === 'global' ? 'flex' : 'none';
      btnUpdate.disabled = !(dshCanUpdate && dshSource === 'global');
      btnUpdate.title = dshCanUpdate && dshSource === 'global' ? '' : '未检测到全局 dsh，无法更新';
    } else if (currentMode === 'npx') {
      elModeDesc.textContent = dshSource === 'npx' && dshFound
        ? `启动时使用 npx 缓存中的固定版本${dshVersion ? `（${dshVersion}）` : ''}`
        : '未检测到 npx 缓存；启动页会提供一次性下载选项';
      elUpdateRow.style.display = dshCanUpdate && dshSource === 'npx' ? 'flex' : 'none';
      btnUpdate.disabled = !(dshCanUpdate && dshSource === 'npx');
      btnUpdate.title = dshCanUpdate && dshSource === 'npx' ? '' : '未检测到 npx 缓存，无法更新';
    } else if (dshSource === 'custom') {
      elModeDesc.textContent = dshFound
        ? `自动模式当前使用自定义启动命令${dshVersion ? `（${dshVersion}）` : ''}；自定义命令需自行更新`
        : `检测到自定义启动命令；${dshDetail || '自定义命令需自行更新'}`;
      elUpdateRow.style.display = 'none';
      btnUpdate.disabled = true;
      btnUpdate.title = '自定义命令需自行更新';
    } else if (dshSource === 'npx' && dshFound) {
      elModeDesc.textContent = `自动模式启动时选择 npx 缓存固定版本${dshVersion ? `（${dshVersion}）` : ''}`;
      elUpdateRow.style.display = dshCanUpdate ? 'flex' : 'none';
      btnUpdate.disabled = !dshCanUpdate;
      btnUpdate.title = dshCanUpdate ? '' : '当前没有可更新的 DSH 运行时';
    } else if (dshSource === 'global' && dshFound) {
      elModeDesc.textContent = `自动模式启动时选择全局 dsh${dshVersion ? `（${dshVersion}）` : ''}`;
      elUpdateRow.style.display = dshCanUpdate ? 'flex' : 'none';
      btnUpdate.disabled = !dshCanUpdate;
      btnUpdate.title = dshCanUpdate ? '' : '当前没有可更新的 DSH 运行时';
    } else {
      elModeDesc.textContent = '目标可用则直接连接；否则按已记录偏好选择 npx 缓存或全局 dsh';
      elUpdateRow.style.display = 'none';
      btnUpdate.disabled = true;
      btnUpdate.title = '未检测到可更新的 DSH 运行时';
    }
  }

  // 初始化：加载当前设置
  (async () => {
    try {
      await loadSettingsIntoUi();
      void detectDsh();
    } catch (error) {
      showSettingsError(error?.message || '无法读取设置');
    }
  })();

  // 开机自启动
  elLogin.addEventListener('change', async () => {
    const requested = elLogin.checked;
    const previous = !requested;
    elLogin.disabled = true;
    await persistSetting({ loginItem: requested }, () => { elLogin.checked = previous; });
    elLogin.disabled = false;
  });

  // 关闭行为
  elClose.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', async () => {
      const previous = elClose.querySelector('button.active')?.dataset.v || 'exit';
      segSelect(elClose, b.dataset.v);
      await persistSetting({ closeAction: b.dataset.v }, () => segSelect(elClose, previous));
    })
  );

  // 服务模式
  elMode.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', async () => {
      if (b.dataset.v === currentMode) return;
      const previous = currentMode;
      currentMode = b.dataset.v;
      refreshModeUi();
      const saved = await persistSetting({ serverMode: currentMode }, () => {
        currentMode = previous;
        refreshModeUi();
      });
      if (saved) await detectDsh();
    })
  );

  // 更新 DSH
  btnUpdate.addEventListener('click', async () => {
    btnUpdate.disabled = true;
    btnUpdate.textContent = '更新中…';
    elLog.style.display = 'block';
    elLog.textContent = '';
    try {
      const result = await window.dshBridge.startDshUpdate();
      if (!result || result.started === false) {
        btnUpdate.disabled = false;
        btnUpdate.textContent = '检查并更新';
        elLog.textContent += `\n✗ 更新请求失败（${result?.message || '操作被拒绝'}）`;
      }
    } catch (e) {
      btnUpdate.disabled = false;
      btnUpdate.textContent = '检查并更新';
      elLog.textContent += `\n✗ 更新请求失败（${e?.message || '设置服务不可用'}）`;
    }
    elLog.scrollTop = elLog.scrollHeight;
  });

  window.dshBridge.onUpdateLog((chunk) => {
    elLog.textContent += chunk;
    elLog.scrollTop = elLog.scrollHeight;
  });

  window.dshBridge.onUpdateDone(async (result) => {
    btnUpdate.disabled = false;
    btnUpdate.textContent = '检查并更新';
    elLog.textContent += result.ok
      ? (result.restartRequired ? '\n✓ 更新完成，请重启应用后生效' : '\n✓ 更新完成')
      : `\n✗ 更新失败（${result.msg}）`;
    elLog.scrollTop = elLog.scrollHeight;
    detectDsh(); // 更新后重新探测版本
  });

  // ---------------- 应用更新 ----------------
  const verEl = $('appVersion');
  const progWrap = $('updateProgressWrap');
  const progBar = $('updateProgressBar');
  const progText = $('updateProgressText');
  const btnInstall = $('btnInstallUpdate');
  const btnCheck = $('btnCheckUpdate');
  const capabilityEl = $('appUpdateCapability');

  let updateCapability = { updateSupported: false, updateReason: '正在检测自动更新能力…' };
  let lastStatus = null;

  function applyUpdateCapability(capability) {
    updateCapability = {
      updateSupported: !!capability?.updateSupported,
      updateReason: capability?.updateReason || ''
    };
    if (updateCapability.updateSupported) {
      capabilityEl.textContent = '自动更新：当前发行格式支持';
      capabilityEl.style.color = 'var(--green)';
      btnCheck.style.display = 'inline-block';
      btnInstall.disabled = false;
      if (!lastStatus || lastStatus.state === 'error' || lastStatus.state === 'not-available') {
        btnCheck.disabled = false;
      }
    } else {
      capabilityEl.textContent = `自动更新不可用：${updateCapability.updateReason || '当前发行格式不支持'}`;
      capabilityEl.style.color = 'var(--red)';
      btnCheck.disabled = true;
      btnCheck.style.display = 'none';
      btnInstall.disabled = true;
      btnInstall.style.display = 'none';
      progWrap.style.display = 'none';
    }
  }

  function showUpdateFailure(message) {
    const text = message || '未知错误';
    verEl.textContent = '更新失败：' + text;
    btnCheck.textContent = '检查应用更新';
    delete btnCheck.dataset.phase;
    btnCheck.style.display = updateCapability.updateSupported ? 'inline-block' : 'none';
    btnCheck.disabled = !updateCapability.updateSupported;
    progWrap.style.display = 'none';
    if (!updateCapability.updateSupported) btnInstall.style.display = 'none';
  }

  function setVersionNotice(prefix, version, suffix) {
    verEl.replaceChildren(document.createTextNode(prefix));
    const strong = document.createElement('b');
    strong.style.color = 'var(--green)';
    strong.textContent = `v${String(version ?? '')}`;
    verEl.append(strong, document.createTextNode(suffix));
  }

  function updateStatusUi(s) {
    if (!s) return;
    lastStatus = s;
    if (!updateCapability.updateSupported) {
      applyUpdateCapability(updateCapability);
      return;
    }
    switch (s.state) {
      case 'checking':
        btnCheck.disabled = true;
        btnCheck.style.display = 'inline-block';
        btnCheck.textContent = '检查中…';
        verEl.textContent = '正在检查更新…';
        break;
      case 'available':
        btnCheck.disabled = false;
        btnCheck.style.display = 'inline-block';
        btnInstall.style.display = 'none';
        setVersionNotice('发现新版本 ', s.version, '，点击下载');
        btnCheck.textContent = '下载更新';
        btnCheck.dataset.phase = 'download';
        break;
      case 'not-available':
        btnCheck.disabled = false;
        btnCheck.style.display = 'inline-block';
        btnInstall.style.display = 'none';
        btnCheck.textContent = '检查应用更新';
        delete btnCheck.dataset.phase;
        verEl.textContent = '当前已是最新版本 v' + s.version;
        break;
      case 'downloading':
        btnCheck.disabled = true;
        btnCheck.style.display = 'inline-block';
        btnInstall.style.display = 'none';
        progWrap.style.display = 'block';
        progBar.style.width = (s.percent || 0).toFixed(1) + '%';
        progText.textContent =
          `正在下载… ${s.transferred && s.total ? formatSize(s.transferred) + ' / ' + formatSize(s.total) : ''}`;
        break;
      case 'downloaded':
        progWrap.style.display = 'none';
        btnCheck.style.display = 'none';
        btnCheck.disabled = true;
        btnInstall.style.display = 'inline-block';
        btnInstall.disabled = false;
        setVersionNotice('新版本 ', s.version, ' 已就绪，可立即安装');
        break;
      case 'error':
        showUpdateFailure(s.message);
        break;
    }
  }

  function formatSize(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round(bytes / 1024) + ' KB';
  }

  // 先注册监听，再注册设置窗口；主进程会通过同一事件通道重放缓存，
  // 避免启动检查事件在 renderer 尚未挂监听时丢失或被重复应用。
  window.dshBridge.onUpdateStatus(updateStatusUi);

  (async () => {
    try {
      await window.dshBridge.setUpdateWindow();
    } catch (e) {
      showUpdateFailure(`状态通道不可用：${e?.message || '未知错误'}`);
    }
    try {
      const info = await window.dshBridge.getAppVersion();
      const normalizedInfo = typeof info === 'string'
        ? { version: info, updateSupported: false, updateReason: '当前版本接口未提供自动更新能力信息' }
        : info;
      if (!normalizedInfo || typeof normalizedInfo !== 'object') throw new Error('版本信息格式无效');
      applyUpdateCapability(normalizedInfo);
      verEl.textContent = '当前版本：v' + (normalizedInfo.version || '未知');
      if (lastStatus) updateStatusUi(lastStatus);
    } catch (e) {
      applyUpdateCapability({ updateSupported: false, updateReason: e?.message || '无法读取更新能力' });
      verEl.textContent = '版本信息读取失败：' + (e?.message || '未知错误');
    }
  })();

  btnCheck.addEventListener('click', async () => {
    if (!updateCapability.updateSupported) {
      showUpdateFailure(updateCapability.updateReason);
      return;
    }
    btnCheck.disabled = true;
    const action = btnCheck.dataset.phase === 'download'
      ? window.dshBridge.downloadAppUpdate
      : window.dshBridge.checkAppUpdate;
    try {
      const result = await action();
      if (!result || !result.ok) {
        if (result?.updateSupported === false) applyUpdateCapability(result);
        showUpdateFailure(result?.message || '更新操作被拒绝');
      }
    } catch (e) {
      showUpdateFailure(e?.message || '更新操作失败');
    }
  });

  btnInstall.addEventListener('click', async () => {
    if (!updateCapability.updateSupported) {
      showUpdateFailure(updateCapability.updateReason);
      return;
    }
    btnInstall.disabled = true;
    try {
      const result = await window.dshBridge.installAppUpdate();
      if (!result || !result.ok) {
        if (result?.updateSupported === false) applyUpdateCapability(result);
        showUpdateFailure(result?.message || '安装操作被拒绝');
        if (result?.retryableInstall) {
          btnInstall.style.display = 'inline-block';
          btnInstall.disabled = false;
        } else if (result?.restartRequired) {
          btnInstall.style.display = 'inline-block';
          btnInstall.disabled = true;
        } else {
          btnInstall.disabled = false;
        }
      } else {
        verEl.textContent = '正在重启并安装更新…';
      }
    } catch (e) {
      showUpdateFailure(e?.message || '安装操作失败');
      btnInstall.disabled = false;
    }
  });

  // ---------------- 更新代理 ----------------
  proxyInput = $('proxyInput');
  proxyStatus = $('proxyStatus');
  npmRegistryInput = $('npmRegistryInput');
  npmRegistryStatus = $('npmRegistryStatus');

  $('btnProxySave').addEventListener('click', async () => {
    const v = proxyInput.value.trim();
    let saved;
    try {
      saved = await window.dshBridge.setSettings({ proxy: v });
    } catch (e) {
      try { await loadSettingsIntoUi(); } catch { /* preserve the error */ }
      proxyStatus.textContent = `保存失败：${e?.message || '设置服务不可用'}`;
      proxyStatus.className = 'status bad';
      return;
    }
    if (!saved || !saved.ok) {
      try { await loadSettingsIntoUi(); } catch { /* preserve the error */ }
      proxyStatus.textContent = saved?.message || '代理保存失败';
      proxyStatus.className = 'status bad';
      return;
    }
    proxyStatus.textContent = v
      ? '已保存并立即应用'
      : (saved.proxyMode === 'auto' ? '已保存并应用自动代理' : '已保存并使用系统代理');
    proxyStatus.className = 'status ok';
    setTimeout(() => { proxyStatus.className = 'status'; }, 4000);
  });

  const btnProxyDetect = $('btnProxyDetect');
  btnProxyDetect.addEventListener('click', async () => {
    if (btnProxyDetect.disabled) return;
    proxyStatus.textContent = '检测中…';
    proxyStatus.className = 'status';
    btnProxyDetect.disabled = true;
    try {
      const r = await window.dshBridge.detectProxy(true); // force 忽略手填，探测可用代理
      if (!r || typeof r !== 'object') throw new Error('代理检测返回数据无效');
      proxyStatus.textContent = r.usable
        ? `已检测到代理（来源：${r.source || '自动检测'}）`
        : (r.source || '未检测到可用代理');
      proxyStatus.className = 'status ' + (r.usable ? 'ok' : 'bad');
      if (r.usable && !proxyInput.value.trim()) {
        proxyInput.value = r.proxy; // 提示用户可保存
      }
    } catch (error) {
      proxyStatus.textContent = `检测失败：${error?.message || '代理服务不可用'}`;
      proxyStatus.className = 'status bad';
    } finally {
      btnProxyDetect.disabled = false;
    }
  });

  // ---------------- 无代理时的 npm 镜像 ----------------
  $('btnNpmRegistrySave').addEventListener('click', async () => {
    const value = npmRegistryInput.value.trim();
    npmRegistryStatus.textContent = '保存中…';
    npmRegistryStatus.className = 'status';
    try {
      const saved = await window.dshBridge.setSettings({ npmRegistry: value });
      if (!saved || !saved.ok) throw new Error(saved?.message || '镜像保存失败');
      // The main process normalises an empty value back to the documented
      // default; reflect that canonical value instead of leaving a blank
      // field that would be surprising on the next settings load.
      const refreshed = await window.dshBridge.getSettings();
      const canonical = refreshed?.settings?.npmRegistry || 'https://registry.npmmirror.com';
      npmRegistryInput.value = canonical;
      npmRegistryStatus.textContent = '已保存（仅影响 DSH 的 npm/npx 下载）';
      npmRegistryStatus.className = 'status ok';
      setTimeout(() => { npmRegistryStatus.className = 'status'; }, 4000);
    } catch (error) {
      try { await loadSettingsIntoUi(); } catch { /* preserve the input on read failure */ }
      npmRegistryStatus.textContent = `保存失败：${error?.message || '设置服务不可用'}`;
      npmRegistryStatus.className = 'status bad';
    }
  });
})();
