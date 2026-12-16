// 抽屉二级页状态机 —— ☰ 打开一级菜单(设置/历史),点进去在同一抽屉内换成
// 二级页(← 返回菜单,✕ 关闭)。评审 R-11:这段 UI 逻辑原来住在 App.tsx,
// 违反 `.trellis/spec/ts/chart-ui.md:89-90`「后续 UI 逻辑(新页面/新入口)一律
// 进 hooks/ 或 components/,不回流 App.tsx」。视图(样式/布局)仍留在 App.tsx,
// 这里只保存页面状态与转移,便于单测与后续复用。
import React from 'react';

export type DrawerPage = 'closed' | 'menu' | 'settings' | 'history';

export interface DrawerController {
  /** 当前页;'closed' = 抽屉收起。 */
  page: DrawerPage;
  /** 是否展开(任何一级/二级页都算展开)。 */
  isOpen: boolean;
  /** ✕ / 遮罩:收起抽屉(任何页都可直接关)。 */
  close(): void;
  /** R5-12:仅当仍停在历史页时收起（异步 openRun 成功后调用，避免误关用户已切到的页）。 */
  closeIfHistory(): void;
  /** ← 或 ☰ 首次打开:回到一级菜单。 */
  showMenu(): void;
  /** 菜单 →「设置」。 */
  showSettings(): void;
  /** 菜单 →「历史」。 */
  showHistory(): void;
  /** ☰ 切换:收起 → 菜单;展开 → 收起(保持原有 toggle 语义)。 */
  toggle(): void;
  /** 安卓硬件返回键(S5-4):二级页 → 菜单,菜单 → 收起;收起时 false(交回系统)。 */
  handleBack(): boolean;
}

/** S5-4(评审 2026-11-08):返回键的页面转移。纯函数 —— 便于不引入 React 测试
 *  环境就能钉住「先腹腔一层,而不是直接掉到系统返回」的行为。 */
export function nextDrawerPageOnBack(page: DrawerPage): DrawerPage | null {
  if (page === 'closed') return null; // 已收起 → 不接管
  return page === 'menu' ? 'closed' : 'menu'; // 二级页 → 回菜单;菜单 → 收起
}

/** R5-12:openRun 异步完成后抽屉页的归宿 —— 仅成功且仍在历史页才关；
 *  读取期间用户已返回菜单/打开设置则保持当前页。 */
export function drawerPageAfterOpenResult(page: DrawerPage, opened: boolean): DrawerPage {
  return opened && page === 'history' ? 'closed' : page;
}

export function useDrawer(): DrawerController {
  const [page, setPage] = React.useState<DrawerPage>('closed');
  const close = React.useCallback(() => setPage('closed'), []);
  const closeIfHistory = React.useCallback(() => {
    setPage((p) => drawerPageAfterOpenResult(p, true));
  }, []);
  const showMenu = React.useCallback(() => setPage('menu'), []);
  const showSettings = React.useCallback(() => setPage('settings'), []);
  const showHistory = React.useCallback(() => setPage('history'), []);
  const toggle = React.useCallback(
    () => setPage((p) => (p === 'closed' ? 'menu' : 'closed')),
    [],
  );
  const handleBack = React.useCallback((): boolean => {
    const next = nextDrawerPageOnBack(page);
    if (next === null) return false;
    setPage(next);
    return true;
  }, [page]);
  return { page, isOpen: page !== 'closed', close, closeIfHistory, showMenu, showSettings, showHistory, toggle, handleBack };
}
