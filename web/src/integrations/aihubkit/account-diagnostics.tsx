import { useState } from "react";
import dayjs, { type Dayjs } from "dayjs";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, DatePicker, Input, InputNumber, Radio, Select, Space, Spin, Table } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { isWailsNativeShell, saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import { hub, type HubApiDiagnostic, type HubApiDiagnosticSummary } from "./api";
import { diagnosticDuration, diagnosticHTTPExport, diagnosticHTTPMessages, diagnosticSummary } from "./http-message";
import { diagnosticHTMLExport } from "./diagnostic-report";
import { diagnosticSpreadsheetExport } from "./diagnostic-spreadsheet";
import { diagnosticTimeBound } from "./diagnostic-time";

function MessageBody({ title, value }: { title: string; value: string }) {
    return <section className="min-w-0 space-y-2">
        <h3 className="text-sm font-medium">{title}</h3>
        <pre aria-label={`${title} HTTP 报文`} tabIndex={0} className="whitespace-pre-wrap break-all rounded-[var(--r-md)] border border-border p-3 font-mono text-xs">{value}</pre>
    </section>;
}

export function HubAccountDiagnostics({ scope }: { scope?: string }) {
    const queryClient = useQueryClient();
    const [selected, setSelected] = useState<number | null>(null);
    const [exporting, setExporting] = useState(false);
    const [exportOpen, setExportOpen] = useState(false);
    const [exportFormat, setExportFormat] = useState<"html" | "xlsx" | "txt">("html");
    const [saving, setSaving] = useState(false);
    const [retention, setRetention] = useState<number | null | undefined>(undefined);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState<{ type: "success" | "info"; text: string } | null>(null);
    const [group, setGroup] = useState<string>();
    const [model, setModel] = useState<string>();
    const [startTime, setStartTime] = useState("");
    const [endTime, setEndTime] = useState("");
    const [appliedFilters, setAppliedFilters] = useState<{ group?: string; model?: string; startTime: string; endTime: string }>({ startTime: "", endTime: "" });
    const logs = useQuery({ queryKey: ["aihubkit", scope, "diagnostics"], queryFn: hub.diagnostics });
    const settingsKey = ["aihubkit", scope, "diagnostic-settings"];
    const settings = useQuery({ queryKey: settingsKey, queryFn: hub.diagnosticSettings });
    const detail = useQuery({ queryKey: ["aihubkit", scope, "diagnostics", selected], queryFn: () => hub.diagnostic(selected!), enabled: selected !== null });
    const records = logs.data || [];
    const rangePresets = [
        { label: "今天", value: () => [dayjs().startOf("day"), dayjs().startOf("minute")] as [Dayjs, Dayjs] },
        { label: "昨天", value: () => [dayjs().subtract(1, "day").startOf("day"), dayjs().subtract(1, "day").endOf("day").startOf("minute")] as [Dayjs, Dayjs] },
        { label: "近 7 天", value: () => [dayjs().subtract(6, "day").startOf("day"), dayjs().startOf("minute")] as [Dayjs, Dayjs] },
        { label: "本周", value: () => [dayjs().subtract((dayjs().day() + 6) % 7, "day").startOf("day"), dayjs().startOf("minute")] as [Dayjs, Dayjs] },
        { label: "近 30 天", value: () => [dayjs().subtract(29, "day").startOf("day"), dayjs().startOf("minute")] as [Dayjs, Dayjs] },
    ];
    const groupRecords = group === undefined ? records : records.filter(row => (row.group || "") === group);
    const start = diagnosticTimeBound(appliedFilters.startTime);
    const end = diagnosticTimeBound(appliedFilters.endTime, true, "minute");
    const draftStart = diagnosticTimeBound(startTime);
    const draftEnd = diagnosticTimeBound(endTime, true, "minute");
    const invalidTime = (draftStart !== undefined && !Number.isFinite(draftStart)) || (draftEnd !== undefined && !Number.isFinite(draftEnd)) || (draftStart !== undefined && draftEnd !== undefined && draftStart > draftEnd);
    const filteredRecords = records.filter(row => {
        const time = new Date(row.created_at).getTime();
        return (appliedFilters.group === undefined || (row.group || "") === appliedFilters.group) &&
            (appliedFilters.model === undefined || (row.model || "") === appliedFilters.model) &&
            (start === undefined || time >= start) && (end === undefined || time <= end);
    });
    const groupOptions = [...new Set(records.map(row => row.group || ""))].sort().map(value => ({ value, label: value || "未关联分组" }));
    const modelOptions = [...new Set(groupRecords.map(row => row.model || ""))].sort().map(value => ({ value, label: value || "未标注模型" }));
    const hasFilters = appliedFilters.group !== undefined || appliedFilters.model !== undefined || !!appliedFilters.startTime || !!appliedFilters.endTime;
    const pendingFilters = group !== appliedFilters.group || model !== appliedFilters.model || startTime !== appliedFilters.startTime || endTime !== appliedFilters.endTime;
    const applyFilters = () => {
        if (invalidTime) return;
        setAppliedFilters({ group, model, startTime, endTime });
    };
    const exportLogs = async (exportFormat: "html" | "xlsx" | "txt") => {
        if (invalidTime || pendingFilters) return;
        setExportOpen(false);
        setExporting(true);
        setError("");
        setNotice(null);
        try {
            const response = await hub.exportDiagnostics({ group: appliedFilters.group, model: appliedFilters.model, start_time: start === undefined ? undefined : new Date(start).toISOString(), end_time: end === undefined ? undefined : new Date(end).toISOString().replace(".999Z", ".999999999Z") });
            const bundle = JSON.parse(await response.data.text()) as { entries: HubApiDiagnostic[] };
            const blob = exportFormat === "xlsx" ? await diagnosticSpreadsheetExport(bundle.entries)
                : new Blob([exportFormat === "html" ? diagnosticHTMLExport(bundle.entries) : diagnosticHTTPExport(bundle.entries)], { type: exportFormat === "html" ? "text/html;charset=utf-8" : "text/plain;charset=utf-8" });
            const result = await saveOwnedOrBrowserBlob(`aihubkit-diagnostics.${exportFormat}`, blob);
            setNotice(result === "saved"
                ? { type: "success", text: isWailsNativeShell() ? "诊断日志已保存到所选位置" : "诊断日志已开始下载" }
                : { type: "info", text: "已取消导出" });
        } catch (cause) { setError(cause instanceof Error ? cause.message : "导出失败，请重试"); }
        finally { setExporting(false); }
    };
    const entry = detail.data;
    const messages = entry ? diagnosticHTTPMessages(entry) : null;
    const saveSettings = async () => {
        if (retention == null) return;
        setSaving(true); setError(""); setNotice(null);
        try {
            const saved = await hub.saveDiagnosticSettings(retention);
            queryClient.setQueryData(settingsKey, saved);
            setRetention(undefined);
            await logs.refetch();
            setNotice({ type: "success", text: `已保存：保留最近 ${saved.retention} 条日志` });
        } catch (cause) { setError(cause instanceof Error ? cause.message : "保存设置失败，请重试"); }
        finally { setSaving(false); }
    };
    return <div className="space-y-3">
        <p className="text-sm text-foreground/60">记录{settings.data ? `最近 ${settings.data.retention} 条` : "当前账号的"} aihubkit 平台 API 请求，包含账号、模型调用和文件上传。业务字段完整保留，Base64 文件内容及二进制文件响应替换为大小和 SHA-256 摘要；导出文件可能包含账号凭据和业务数据，请只交给管理员排查。</p>
        {(error || logs.error || settings.error) && <Alert type="error" showIcon title={error || logs.error?.message || settings.error?.message} />}
        {notice && <Alert type={notice.type} showIcon title={notice.text} />}
        <section aria-label="日志保留设置" className="space-y-2 rounded-[var(--r-md)] border border-border p-3">
            <Space wrap>
                <label htmlFor="aihubkit-log-retention" className="text-sm">保留日志条数</label>
                <InputNumber id="aihubkit-log-retention" value={retention === undefined ? settings.data?.retention : retention} min={1} precision={0} onChange={setRetention} disabled={!settings.data || saving || exporting} />
                <Button loading={saving} disabled={!settings.data || retention == null || retention === settings.data.retention || exporting} onClick={() => void saveSettings()}>保存设置</Button>
            </Space>
            <p className="text-xs text-foreground/60">默认 500 条，可自行设置正整数，按账号保存。调小后会立即清理超出数量的最旧日志。</p>
        </section>
        <Space wrap>
            <Button type="primary" icon={<DownloadOutlined aria-hidden="true" />} loading={exporting} disabled={saving || invalidTime || pendingFilters} onClick={() => setExportOpen(true)}>{hasFilters ? "导出筛选日志" : "导出诊断日志"}</Button>
            <Button loading={logs.isFetching} onClick={() => void logs.refetch()}>刷新日志</Button>
        </Space>
        <section aria-label="日志筛选" className="space-y-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select aria-label="筛选分组" placeholder="全部分组" className="w-full min-w-0" value={group} options={groupOptions} allowClear showSearch={{ optionFilterProp: "label" }} onChange={value => { setGroup(value); setModel(undefined); }} />
                <Select aria-label="筛选模型" placeholder="全部模型" className="w-full min-w-0" value={model} options={modelOptions} allowClear showSearch={{ optionFilterProp: "label" }} onChange={setModel} />
                <DatePicker.RangePicker
                    aria-label="时间范围"
                    className="w-full sm:col-span-2"
                    value={[startTime ? dayjs(startTime) : null, endTime ? dayjs(endTime) : null]}
                    onChange={dates => {
                        setStartTime(dates?.[0]?.format("YYYY-MM-DDTHH:mm") || "");
                        setEndTime(dates?.[1]?.format("YYYY-MM-DDTHH:mm") || "");
                    }}
                    allowEmpty={[true, true]}
                    presets={rangePresets}
                    showTime={{ format: "HH:mm" }}
                    format="YYYY-MM-DD HH:mm"
                    placeholder={["开始时间", "结束时间"]}
                />
            </div>
            <Space wrap>
                <Button type="primary" disabled={invalidTime || !pendingFilters || logs.isFetching || exporting} onClick={applyFilters}>查询日志</Button>
                <Button disabled={!hasFilters && !pendingFilters} onClick={() => { setGroup(undefined); setModel(undefined); setStartTime(""); setEndTime(""); setAppliedFilters({ startTime: "", endTime: "" }); }}>清空筛选</Button>
                <span className="text-xs text-foreground/60">显示 {filteredRecords.length} / {records.length} 条</span>
            </Space>
            <p className="text-xs text-foreground/60">按本地已加载日志筛选，不请求平台服务。调整条件后点击「查询日志」生效；时间包含开始和结束边界，结束时间包含所选分钟内的全部记录。</p>
            {pendingFilters && !invalidTime && <p role="status" className="text-xs text-foreground/60">筛选条件已更改，点击「查询日志」后生效。</p>}
            {invalidTime && <Alert type="error" showIcon title="时间范围无效，开始时间不能晚于结束时间" />}
        </section>
        <Table<HubApiDiagnosticSummary> size="small" rowKey="id" loading={logs.isFetching} dataSource={filteredRecords} scroll={{ x: 1080 }} pagination={{ pageSize: 10, showSizeChanger: false }} columns={[
            { title: "时间", dataIndex: "created_at", render: (value: string) => new Date(value).toLocaleString() },
            { title: "接口", dataIndex: "url", render: (value: string, row) => <span className="break-all">{row.method} {value}</span> },
            { title: "分组", dataIndex: "group", render: (value?: string) => value || "未关联分组" },
            { title: "模型", dataIndex: "model", render: (value?: string) => value || "未标注模型" },
            { title: "状态", dataIndex: "response_status", render: (value: number) => value || "连接失败" },
            { title: "耗时", dataIndex: "duration_ms", render: diagnosticDuration },
            { title: "操作", key: "actions", fixed: "right", width: 110, render: (_, row) => <Button size="small" onClick={() => setSelected(row.id)}>查看报文</Button> },
        ]} />
        <AppModal open={exportOpen} title="导出诊断日志" onCancel={() => setExportOpen(false)} onOk={() => void exportLogs(exportFormat)} okText="开始导出" cancelText="取消" width={520}>
            <div className="space-y-4">
                <p className="text-sm text-foreground/60">导出范围：{hasFilters ? "当前筛选结果" : "全部保留日志"}，约 {filteredRecords.length} 条。</p>
                {hasFilters && <p className="break-all text-xs text-foreground/60">分组：{appliedFilters.group === undefined ? "全部分组" : appliedFilters.group || "未关联分组"} · 模型：{appliedFilters.model === undefined ? "全部模型" : appliedFilters.model || "未标注模型"}</p>}
                {(appliedFilters.startTime || appliedFilters.endTime) && <p className="text-xs text-foreground/60">时间：{appliedFilters.startTime.replace("T", " ") || "不限"} 至 {appliedFilters.endTime.replace("T", " ") || "不限"}（包含边界）</p>}
                <Radio.Group aria-label="导出格式" value={exportFormat} onChange={event => setExportFormat(event.target.value)} className="w-full">
                    <Space orientation="vertical" size="middle" className="w-full">
                        <Radio value="html"><span className="font-medium">HTML 报告（推荐）</span><p className="text-xs text-foreground/60">浏览器离线打开，支持折叠报文和搜索日志。</p></Radio>
                        <Radio value="xlsx"><span className="font-medium">Excel 表格</span><p className="text-xs text-foreground/60">按列筛选、定位日志，可复制请求和响应报文。</p></Radio>
                        <Radio value="txt"><span className="font-medium">TXT 纯文本</span><p className="text-xs text-foreground/60">按日志编号连续排列，便于在文本编辑器中查看。</p></Radio>
                    </Space>
                </Radio.Group>
                <p className="text-xs text-foreground/60">三种格式均包含分组、模型等信息，以及格式化的 HTTP 请求和响应。</p>
            </div>
        </AppModal>
        <AppModal open={selected !== null} title="HTTP 报文详情" onCancel={() => setSelected(null)} footer={null} width={1000}>
            <div className="max-h-[75vh] space-y-4 overflow-auto">
                {detail.isLoading && <Spin aria-label="正在加载报文" />}
                {detail.error && <Alert type="error" showIcon title={detail.error.message} />}
                {entry && <>
                    <p className="break-all font-mono text-sm">{entry.method} {entry.url}</p>
                    <p className="text-sm text-foreground/60">{diagnosticSummary(entry)}</p>
                    {entry.error && <Alert type="error" showIcon title={entry.error} />}
                    {messages && <>
                        <MessageBody title="请求" value={messages.request} />
                        <MessageBody title="响应" value={messages.response} />
                    </>}
                </>}
            </div>
        </AppModal>
    </div>;
}
