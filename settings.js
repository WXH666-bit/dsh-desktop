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
})();
