import { shortcut } from "./platform.mjs";
import React from "react";
import {
  Globe2,
  PanelLeftClose,
  Plus,
  ScanEye,
  Server,
  Settings,
  SlidersHorizontal,
} from "lucide-react";
import logo from "./logo.png";
import { WorkspaceTabs } from "./workspace-tabs";
import { AccountMenu } from "./account";
import { useSSHNavigation } from "./remote-hosts";
import { useTranslation } from "./interface-language.mjs";

export function WorkspaceSidebar({
  tabs,
  saved,
  active,
  home,
  busy,
  ready,
  running,
  runtimeLabel,
  network,
  onHome,
  onBrowser,
  onNewPage,
  onNewPrivate,
  onBrowserSettings,
  onSelect,
  onClose,
  onRename,
  onPin,
  onReorder,
  splitDrag,
  onSettings,
  onAccountConfirm,
  onAccountStatus,
  onSafety,
  onCollapse,
  updateAction,
}) {
  const tr = useTranslation();
  const ssh = useSSHNavigation();
  if (ssh?.expanded) return null;
  const healthy = ready && network.mode === "open";
  const browserSelected = !home && tabs.some((tab) => tab.id === active);
  return (
    <div className="workspace-sidebar-stack">
      <aside className="workspace-sidebar" aria-label={tr("浏览器与环境")}>
        <div className="sidebar-top">
          <button
            type="button"
            className={`sidebar-brand ${home ? "selected" : ""}`}
            onClick={onHome}
            aria-label={tr("工作台")}
            aria-current={home ? "page" : undefined}
            title={tr("工作台")}
          >
            <img className="brand-logo" src={logo} alt="" />
            <span>Cage Chrome</span>
          </button>
          <button
            className="icon-button"
            onClick={onCollapse}
            aria-label={tr("收起侧栏")}
            title={tr("收起侧栏")}
          >
            <PanelLeftClose size={17} />
          </button>
        </div>
        <nav className="sidebar-navigation" aria-label={tr("主导航")}>
          {ssh && (
            <button
              className="sidebar-link ssh-navigation"
              onClick={ssh.open}
              aria-label={tr("SSH 主机")}
            >
              <Server size={17} />
              SSH
            </button>
          )}
          <div className={`sidebar-browser-row ${browserSelected ? "selected" : ""}`}>
            <button
              className="sidebar-link"
              onClick={onBrowser}
              disabled={!ready || busy}
              aria-label={tr("打开浏览器")}
              title={tr("打开浏览器")}
            >
              <Globe2 size={17} />
              {tr("浏览器")}
            </button>
          </div>
          <button
            className="sidebar-link"
            onClick={onNewPage}
            disabled={!ready || busy}
            aria-label={tr("新建网页")}
            title={`${tr("新建网页")} ${shortcut("⌘T")}`}
          >
            <Plus size={17} />
            {tr("新建网页")}
          </button>
          <button
            className="sidebar-link"
            onClick={onNewPrivate}
            disabled={!ready || busy}
            aria-label={tr("新建无痕标签")}
            title={`${tr("新建无痕标签")} ${shortcut("⌘⇧N")}`}
          >
            <ScanEye size={17} />
            {tr("新建无痕标签")}
          </button>
          <button
            className="sidebar-link"
            onClick={onBrowserSettings}
            disabled={!ready || busy}
            aria-label={tr("浏览器设置")}
            title={tr("浏览器设置")}
          >
            <SlidersHorizontal size={17} />
            {tr("浏览器设置")}
          </button>
        </nav>
        <div className="sidebar-scroll">
          <div className="sidebar-section-heading">
            <span>{tr("标签页")}</span>
            <span className="sidebar-section-actions">
              <button
                className="icon-button"
                onClick={onNewPage}
                aria-label={tr("新建网页")}
                title={`${tr("新建网页")} ${shortcut("⌘T")}`}
                disabled={!ready || busy}
              >
                <Plus size={15} />
              </button>
            </span>
          </div>
          {tabs.length > 0 ? (
            <WorkspaceTabs
              tabs={tabs}
              saved={saved}
              active={home ? "" : active}
              label={tr("浏览器标签页")}
              busy={busy}
              ready={ready}
              onSelect={onSelect}
              onClose={onClose}
              onRename={onRename}
              onPin={onPin}
              onSidebarReorder={(from, to) => onReorder?.(from, to)}
              splitDrag={splitDrag}
            />
          ) : (
            <p className="sidebar-empty">
              {running ? tr("点击“新建网页”开始浏览") : tr("启动环境后即可使用隔离浏览器")}
            </p>
          )}
        </div>
        <div className="sidebar-bottom">
          <button className="sidebar-status" onClick={onSafety}>
            <i className={`status-dot ${network.mode}`} />
            <span>{healthy ? tr("环境运行正常") : runtimeLabel}</span>
          </button>
          <div className="sidebar-footer-actions">
            <AccountMenu onSettings={onSettings} onConfirm={onAccountConfirm} onStatus={onAccountStatus} busy={busy} />
            <button
              className="icon-button"
              aria-label={tr("设置")}
              title={`${tr("设置")} ${shortcut("⌘,")}`}
              onClick={() => onSettings("keyboard")}
            >
              <Settings size={17} />
            </button>
            {updateAction}
          </div>
        </div>
      </aside>
    </div>
  );
}
