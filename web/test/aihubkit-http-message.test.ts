import { expect, test } from "bun:test";
import { diagnosticHTTPExport, diagnosticHTTPMessages, diagnosticSummary } from "@/integrations/aihubkit/http-message";
import { diagnosticHTMLExport } from "@/integrations/aihubkit/diagnostic-report";
import { diagnosticTimeBound } from "@/integrations/aihubkit/diagnostic-time";
import type { HubApiDiagnostic } from "@/integrations/aihubkit/api";

const entry: HubApiDiagnostic = {
    id: 1, group: "video", model: "Seedance-2", created_at: "2026-01-01T00:00:00Z", method: "POST", url: "https://api.example:8443/v1/videos?mode=fast#ignore",
    request_proto: "HTTP/1.1", request_target: "/v1/videos?mode=fast", request_host: "api.example:8443", request_content_length: 31,
    request_headers: '{"Authorization":["Bearer fixture"],"Content-Type":["application/json"]}', request_body: '{\n  "id": 9007199254740993\n}',
    response_status: 200, response_proto: "HTTP/1.1", response_status_line: "200 OK", response_headers: '{"Set-Cookie":["first=1","second=2"]}', response_body: '{"status":"pending"}',
    duration_ms: 123, request_body_bytes: 31, response_body_bytes: 20,
};

test("HTTP messages use start lines, repeated headers, CRLF, a blank line and formatted JSON", () => {
    const messages = diagnosticHTTPMessages(entry);
    expect(messages.request).toBe('POST /v1/videos?mode=fast HTTP/1.1\r\nAuthorization: Bearer fixture\r\nContent-Type: application/json\r\nHost: api.example:8443\r\nContent-Length: 31\r\n\r\n{\n  "id": 9007199254740993\n}');
    expect(messages.response).toBe('HTTP/1.1 200 OK\r\nSet-Cookie: first=1\r\nSet-Cookie: second=2\r\n\r\n{\n  "status": "pending"\n}');
});

test("JSON display indents nested values while preserving number and string tokens", () => {
    const body = String.raw`{"id":9007199254740993,"id":1.234567890123456789e+30,"data":[{"text":"quote: \" , { } [ ] : \\ \n","empty":[]},{}],"ok":true,"nil":null}`;
    const expected = String.raw`{
  "id": 9007199254740993,
  "id": 1.234567890123456789e+30,
  "data": [
    {
      "text": "quote: \" , { } [ ] : \\ \n",
      "empty": []
    },
    {}
  ],
  "ok": true,
  "nil": null
}`;
    const messages = diagnosticHTTPMessages({ ...entry, request_body: body, response_body: body });
    expect(messages.request.split("\r\n\r\n")[1]).toBe(expected);
    expect(messages.response.split("\r\n\r\n")[1]).toBe(expected);
});

test("non-JSON and incomplete response bodies remain unchanged", () => {
    for (const body of ["", "  upstream timeout\r\ntry again  ", '<html>{"error":502}</html>', '{"incomplete":']) {
        const messages = diagnosticHTTPMessages({ ...entry, request_body: body, response_body: body });
        expect(messages.request).toEndWith("\r\n\r\n" + body);
        expect(messages.response).toEndWith("\r\n\r\n" + body);
    }
});

test("TXT export contains the same summary and HTTP messages as the detail page", () => {
    const second = { ...entry, id: 2, response_status: 0, error: "connection refused" };
    const exported = diagnosticHTTPExport([entry, second]);
    const messages = diagnosticHTTPMessages(entry);
    expect(exported).toContain("共 2 条\r\n");
    expect(exported).toContain(diagnosticSummary(entry));
    expect(exported).toContain("分组：video · 模型：Seedance-2");
    expect(exported).toContain("请求\r\n" + messages.request);
    expect(exported).toContain("响应\r\n" + messages.response);
    expect(exported).toContain("===== 日志 #2 =====");
    expect(exported).toContain("错误：connection refused");
    expect(exported).toContain("响应\r\n未收到 HTTP 响应");
    expect(entry.response_body).toBe('{"status":"pending"}');
    expect(diagnosticHTTPExport([])).toContain("共 0 条\r\n");
});

test("HTML reports escape HTTP content and preserve formatted JSON", () => {
    const report = diagnosticHTMLExport([{ ...entry, response_body: '{"text":"</pre><script>window.injected=true</script>&"}' }]);
    expect(report).toContain('&lt;/pre&gt;&lt;script&gt;window.injected=true&lt;/script&gt;&amp;');
    expect(report).not.toContain("<script>window.injected=true");
    expect(report).toContain('&quot;id&quot;: 9007199254740993');
    expect(report).toContain("分组：video · 模型：Seedance-2");
    expect(diagnosticHTMLExport([])).toContain("没有符合条件的诊断日志。");
});

test("time bounds include the selected end second or minute and allow open ends", () => {
    const start = diagnosticTimeBound("2026-11-29T16:10:56")!;
    const end = diagnosticTimeBound("2026-11-29T16:10:56", true)!;
    expect(end - start).toBe(999);
    expect(diagnosticTimeBound("2026-11-29T16:10", true, "minute")! - diagnosticTimeBound("2026-11-29T16:10")!).toBe(59_999);
    expect(start).toBe(new Date(2026, 10, 29, 16, 10, 56).getTime());
    expect(diagnosticTimeBound("")).toBeUndefined();
    expect(Number.isNaN(diagnosticTimeBound("invalid"))).toBe(true);
});

test("historical records do not invent a protocol version or a content length", () => {
    const messages = diagnosticHTTPMessages({ ...entry, request_proto: undefined, request_target: undefined, request_host: undefined, request_content_length: undefined, response_proto: undefined, response_status_line: undefined });
    expect(messages.request).toStartWith("POST /v1/videos?mode=fast HTTP/[版本未记录]\r\n");
    expect(messages.request).not.toContain("Content-Length:");
    expect(messages.request).not.toContain("#ignore");
    expect(messages.response).toStartWith("HTTP/[版本未记录] 200\r\n");
});

test("HTTP/2 version and connection failures are preserved without inventing a status", () => {
    expect(diagnosticHTTPMessages({ ...entry, request_proto: "HTTP/2.0", response_proto: "HTTP/2.0", response_status_line: "200 OK" }).response).toStartWith("HTTP/2.0 200 OK\r\n");
    expect(diagnosticHTTPMessages({ ...entry, response_status: 0, error: "connection refused" }).response).toBe("未收到 HTTP 响应");
});
