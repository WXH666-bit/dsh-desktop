/**
 * 等待页脚本（外部文件：CSP script-src 'self' 不允许内联脚本）
 */
(function () {
  const statusEl = document.getElementById('status');
  const btns = document.getElementById('btns');
  const spinner = document.querySelector('.spinner');

  document.getElementById('retry').onclick = () => {
    document.body.classList.remove('err');
    btns.style.display = 'none';
    spinner.style.display = 'block';
    statusEl.textContent = '正在重新连接…';
    if (window.dshBridge) window.dshBridge.retryConnect();
  };
  document.getElementById('cfg').onclick = () => {
    if (window.dshBridge) window.dshBridge.openConfigFolder();
  };

  if (window.dshBridge) {
    window.dshBridge.onStatus((s) => {
      statusEl.textContent = s.text;
      if (s.kind === 'error') {
        document.body.classList.add('err');
        btns.style.display = 'flex';
      }
    });
  }
})();
