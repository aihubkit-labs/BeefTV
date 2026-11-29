import type { HubApiDiagnostic } from "./api";

function headersFromJSON(raw: string): Array<[string, string]> {
    if (!raw || raw === "null") return [];
    const value = JSON.parse(raw) as Record<string, string | string[]>;
    return Object.entries(value).flatMap(([name, values]) =>
        (Array.isArray(values) ? values : [values]).map(value => [name, value] as [string, string]));
}

function formatJSONBody(body: string): string {
    try { JSON.parse(body); } catch { return body; }
    // Format tokens directly so large numbers, duplicate keys and string escapes stay intact.
    const tokens = body.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) || [];
    let depth = 0;
    const newline = () => "\n" + "  ".repeat(depth);
    return tokens.map((token, index) => {
        if (token === "{" || token === "[") {
            if (tokens[index + 1] === (token === "{" ? "}" : "]")) return token;
            depth++;
            return token + newline();
        }
        if (token === "}" || token === "]") {
            if (tokens[index - 1] === (token === "}" ? "{" : "[")) return token;
            depth--;
            return newline() + token;
        }
        if (token === ",") return token + newline();
        if (token === ":") return ": ";
        return token;
    }).join("");
}

function message(startLine: string, headers: Array<[string, string]>, body: string) {
    return [startLine, ...headers.map(([name, value]) => `${name}: ${value}`)].join("\r\n") + "\r\n\r\n" + formatJSONBody(body);
}

export function diagnosticHTTPMessages(entry: HubApiDiagnostic) {
    const url = new URL(entry.url);
    const requestHeaders = headersFromJSON(entry.request_headers);
    const hasHeader = (name: string) => requestHeaders.some(([key]) => key.toLowerCase() === name);
    if (!hasHeader("host")) requestHeaders.push(["Host", entry.request_host || url.host]);
    if (!hasHeader("content-length") && entry.request_content_length != null) {
        requestHeaders.push(["Content-Length", String(entry.request_content_length)]);
    }
    const target = entry.request_target || (url.pathname || "/") + url.search;
    const request = message(`${entry.method} ${target} ${entry.request_proto || "HTTP/[版本未记录]"}`, requestHeaders, entry.request_body);
    const response = entry.response_status
        ? message(`${entry.response_proto || "HTTP/[版本未记录]"} ${entry.response_status_line || entry.response_status}`, headersFromJSON(entry.response_headers), entry.response_body)
        : "未收到 HTTP 响应";
    return { request, response };
}

export const diagnosticDuration = (milliseconds: number) => `${(milliseconds / 1000).toFixed(3)} 秒`;

export function diagnosticSummary(entry: HubApiDiagnostic) {
    return `${new Date(entry.created_at).toLocaleString()} · 分组：${entry.group || "未关联分组"} · 模型：${entry.model || "未标注模型"} · 状态：${entry.response_status || "连接失败"} · 耗时：${diagnosticDuration(entry.duration_ms)} · 请求：${entry.request_body_bytes} 字节 · 响应：${entry.response_body_bytes} 字节`;
}

export function diagnosticHTTPExport(entries: readonly HubApiDiagnostic[]) {
    const records = entries.map(entry => {
        const messages = diagnosticHTTPMessages(entry);
        return [
            `===== 日志 #${entry.id} =====`, `${entry.method} ${entry.url}`, diagnosticSummary(entry),
            ...(entry.error ? [`错误：${entry.error}`] : []),
            "", "请求", messages.request, "", "响应", messages.response,
        ].join("\r\n");
    });
    return ["aihubkit API 诊断日志", `共 ${entries.length} 条`, "", records.join("\r\n\r\n")].join("\r\n") + "\r\n";
}
