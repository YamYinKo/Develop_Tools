// =========================================================================
// 启动入口
// =========================================================================
window.addEventListener('DOMContentLoaded', () => {
  renderSidebarMenu();
  SplitPaneManager.init();
  switchToolModule('json-parser');
});
