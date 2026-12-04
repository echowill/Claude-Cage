import React, { useEffect, useState } from "react";
import { api } from "./api";
import { SafetyMessage } from "./safety-message";
import { useTranslation } from "./interface-language.mjs";

export function EnvironmentVersions({ status, onConfirm }) {
  const tr = useTranslation();
  const [data, setData] = useState(null), [error, setError] = useState(""), [loading, setLoading] = useState(false), [starting, setStarting] = useState(false);
  const refresh = async () => {
    setLoading(true);
    try {
      const versions = await api("/environment/versions");
      setData(versions);
      setError("");
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    let live = true;
    setLoading(true);
    api("/environment/versions")
      .then((next) => {
        if (!live) return;
        setData(next);
        setError("");
      })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [status.vm_running, status.job?.running]);
  const busy = Boolean(status.job?.running) || starting;
  const update = async (tools) => {
    if (!(await onConfirm({
      title: tools ? "更新浏览器组件？" : "更新环境组件？",
      body: "浏览器会短暂重启，已保存的登录状态和扩展会保留。",
      confirm: tools ? "更新浏览器" : "更新组件",
    }))) return;
    setStarting(true); setError("");
    try { await api(tools ? "/environment/tools" : "/environment/update", {}); }
    catch (e) { setError(e.message); }
    finally { setStarting(false); }
  };
  const componentLabels = { current: "已同步", update_required: "需要更新", stopped: "环境已停止", unknown: "暂时无法确认" };
  const toolNames = { chromium: "浏览器", proxy: "代理核心" };
  const toolRows = data?.tools ? Object.entries(toolNames).filter(([key]) => data.tools[key]) : [];
  return (
    <section className="environment-versions" aria-label={tr("环境版本")}>
      <h4>{tr("版本与组件")}</h4>
      <div className="setting-summary-row"><span>{tr("控制服务")}</span><strong>{data?.controller?.version || "—"}</strong></div>
      <div className="setting-summary-row"><span>{tr("环境组件")}</span><strong>{componentLabels[data?.components?.status] ? tr(componentLabels[data.components.status]) : (loading ? tr("正在读取…") : tr("暂时无法确认"))}</strong></div>
      {toolRows.length > 0 && <table className="environment-tool-table">
        <thead><tr><th>{tr("工具")}</th><th>{tr("当前版本")}</th><th>{tr("受管版本")}</th></tr></thead>
        <tbody>
          {toolRows.map(([key, name]) => <tr key={key}><td>{tr(name)}</td><td>{data.tools[key]?.current || "—"}</td><td>{tr(data.tools[key]?.required || "—")}</td></tr>)}
        </tbody>
      </table>}
      {(error || data?.error) && <p role="alert" className="error-message"><SafetyMessage message={error || data.error} /></p>}
      <div className="environment-version-actions">
        <button disabled={loading || busy} onClick={refresh}>{loading ? tr("正在读取…") : tr("刷新版本")}</button>
        {data?.components?.update_required && <button className="primary" disabled={busy || !status.vm_running} onClick={() => update(false)}>{tr("更新环境组件")}</button>}
        <button disabled={busy || !data?.tools_update_allowed} onClick={() => update(true)}>{tr("更新浏览器组件")}</button>
      </div>
      <p className="field-help">{tr("组件更新保留虚拟磁盘与浏览器登录状态。更新依赖通过已选代理下载；无需放行业务网络，也不会自动恢复已暂停的外网。")}</p>
    </section>
  );
}
