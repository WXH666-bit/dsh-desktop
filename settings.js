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

  let currentMode = 'npx';
  let dshFound = false;

  function segSelect(container, value) {
    container.querySelectorAll('button').forEach((b) =>
      b.classList.toggle('active', b.dataset.v === value)
    );
  }

  async function detectDsh() {
    elDshStatus.textContent = '检测中…';
    elDshStatus.className = 'status';
    try {
      const r = await window.dshBridge.detectDsh();
      dshFound = r.found;
      if (r.found) {
        elDshStatus.textContent = r.version ? `已安装 ${r.version}` : '已安装';
        elDshStatus.className = 'status ok';
      } else {
        elDshStatus.textContent = '未检测到全局 dsh';
        elDshStatus.className = 'status bad';
      }
    } catch (e) {
      dshFound = false;
      elDshStatus.textContent = '检测失败';
      elDshStatus.className = 'status bad';
    }
    refreshModeUi();
  }

  function refreshModeUi() {
    segSelect(elMode, currentMode);
    if (currentMode === 'global') {
      elModeDesc.textContent = dshFound
        ? '使用全局安装的 dsh web 命令启动，启动更快'
        : '未检测到全局 dsh，选择此模式将无法启动服务';
      elUpdateRow.style.display = 'flex';
      btnUpdate.disabled = !dshFound;
      btnUpdate.title = dshFound ? '' : '未检测到全局 dsh，无法更新';
    } else {
      elModeDesc.textContent = '通过 npx 自动下载运行（无需预装，首次较慢）';
      elUpdateRow.style.display = 'none';
      elLog.style.display = 'none';
    }
  }

  // 初始化：加载当前设置
  (async () => {
    const { settings, loginItemActual } = await window.dshBridge.getSettings();
    elLogin.checked = !!settings.loginItem;
    // 以系统实际状态为准（用户可能在外部改过登录项）
    if (loginItemActual !== undefined && !settings.loginItem !== !loginItemActual) {
      elLogin.checked = !!loginItemActual;
    }
    currentMode = settings.serverMode || 'npx';
    segSelect(elClose, settings.closeAction === 'tray' ? 'tray' : 'exit');
    refreshModeUi();
    detectDsh();
  })();

  // 开机自启动
  elLogin.addEventListener('change', () => {
    window.dshBridge.setSettings({ loginItem: elLogin.checked });
  });

  // 关闭行为
  elClose.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      segSelect(elClose, b.dataset.v);
      window.dshBridge.setSettings({ closeAction: b.dataset.v });
    })
  );

  // 服务模式
  elMode.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.v === currentMode) return;
      currentMode = b.dataset.v;
      window.dshBridge.setSettings({ serverMode: currentMode });
      refreshModeUi();
    })
  );

  // 更新 DSH
  btnUpdate.addEventListener('click', async () => {
    btnUpdate.disabled = true;
    btnUpdate.textContent = '更新中…';
    elLog.style.display = 'block';
    elLog.textContent = '';
    await window.dshBridge.startDshUpdate();
  });

  window.dshBridge.onUpdateLog((chunk) => {
    elLog.textContent += chunk;
    elLog.scrollTop = elLog.scrollHeight;
  });

  window.dshBridge.onUpdateDone(async (result) => {
    btnUpdate.disabled = false;
    btnUpdate.textContent = '检查并更新';
    elLog.textContent += result.ok
      ? '\n✓ 更新完成'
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

  window.dshBridge.setUpdateWindow();

  window.dshBridge.getAppVersion().then((v) => {
    verEl.textContent = '当前版本：v' + v;
  });

  function updateStatusUi(s) {
    switch (s.state) {
      case 'checking':
        btnCheck.disabled = true;
        verEl.textContent = '正在检查更新…';
        break;
      case 'available':
        btnCheck.disabled = false;
        verEl.innerHTML = `发现新版本 <b style="color:var(--green)">v${s.version}</b>，点击下载`;
        btnCheck.textContent = '下载更新';
        btnCheck.dataset.phase = 'download';
        break;
      case 'not-available':
        btnCheck.disabled = false;
        verEl.textContent = '当前已是最新版本 v' + s.version;
        break;
      case 'downloading':
        btnCheck.disabled = true;
        progWrap.style.display = 'block';
        progBar.style.width = (s.percent || 0).toFixed(1) + '%';
        progText.textContent =
          `正在下载… ${s.transferred && s.total ? formatSize(s.transferred) + ' / ' + formatSize(s.total) : ''}`;
        break;
      case 'downloaded':
        progWrap.style.display = 'none';
        btnCheck.style.display = 'none';
        btnInstall.style.display = 'inline-block';
        verEl.innerHTML = `新版本 <b style="color:var(--green)">v${s.version}</b> 已就绪，可立即安装`;
        break;
      case 'error':
        btnCheck.disabled = false;
        btnCheck.textContent = '检查应用更新';
        delete btnCheck.dataset.phase;
        progWrap.style.display = 'none';
        verEl.textContent = '更新失败：' + (s.message || '未知错误') + '（开发模式下不可用属正常现象）';
        break;
    }
  }

  function formatSize(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return Math.round(bytes / 1024) + ' KB';
  }

  window.dshBridge.onUpdateStatus(updateStatusUi);

  btnCheck.addEventListener('click', async () => {
    if (btnCheck.dataset.phase === 'download') {
      await window.dshBridge.downloadAppUpdate();
    } else {
      await window.dshBridge.checkAppUpdate();
    }
  });

  btnInstall.addEventListener('click', () => {
    window.dshBridge.installAppUpdate();
  });

  // ---------------- 更新代理 ----------------
  const proxyInput = $('proxyInput');
  const proxyStatus = $('proxyStatus');

  (async () => {
    const { settings } = await window.dshBridge.getProxySetting();
    proxyInput.value = settings.proxy || '';
    if (!settings.proxy) proxyStatus.textContent = '自动检测模式';
  })();

  $('btnProxySave').addEventListener('click', async () => {
    const v = proxyInput.value.trim();
    await window.dshBridge.setProxySetting({ proxy: v });
    // 立即生效并验证连通性
    window.dshBridge.checkAppUpdate().catch(() => {}); // 触发 check 内的代理重载逻辑
    proxyStatus.textContent = v ? '已保存，下次检查更新时生效' : '已保存（自动检测）';
    proxyStatus.className = 'status ok';
    setTimeout(() => { proxyStatus.className = 'status'; }, 4000);
  });

  $('btnProxyDetect').addEventListener('click', async () => {
    proxyStatus.textContent = '检测中…';
    proxyStatus.className = 'status';
    const r = await window.dshBridge.detectProxy(true); // force 忽略手填，探测可用代理
    proxyStatus.textContent = `${r.source}${r.usable ? '：' + r.proxy : ''}`;
    proxyStatus.className = 'status ' + (r.usable ? 'ok' : 'bad');
    if (r.usable && !proxyInput.value.trim()) {
      proxyInput.value = r.proxy; // 提示用户可保存
    }
  });
})();
