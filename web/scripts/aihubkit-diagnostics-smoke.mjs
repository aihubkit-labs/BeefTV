// Exercise the real diagnostics UI with synthetic messages and a native-save binding fixture.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { pathToFileURL } from "node:url";
import { diagnosticHTMLExport } from "../src/integrations/aihubkit/diagnostic-report";
import { diagnosticSpreadsheetExport } from "../src/integrations/aihubkit/diagnostic-spreadsheet";
import { diagnosticHTTPMessages } from "../src/integrations/aihubkit/http-message";

const web = resolve(import.meta.dir, "..");
await mkdir(resolve(web, ".local"), { recursive: true });
const fixture = await mkdtemp(resolve(web, ".local/aihubkit-diagnostics-"));
const screenshots = resolve(web, "../.local/cache/diagnostics-ui");
await mkdir(screenshots, { recursive: true });
let server, browser;
const localSecond = value => {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/:00$/, "");
};
const localMinute = value => localSecond(value).slice(0, 16).replace("T", " ");
const entry = { id: 1, group: "video_官key", model: "Seedance-2", created_at: "2026-01-01T00:00:00Z", method: "POST", url: "https://api.example/v1/generate", request_proto: "HTTP/1.1", request_host: "api.example", request_target: "/v1/generate", request_content_length: 35, response_proto: "HTTP/1.1", response_status_line: "422 Unprocessable Entity", response_status: 422, duration_ms: 123,
    request_body_bytes: 35, response_body_bytes: 31, request_headers: '{"Authorization":["Bearer fixture-key"]}', request_body: '{"prompt":"完整请求内容"}',
    response_headers: '{"X-Request-Id":["fixture-id"]}', response_body: '{"error":"完整响应错误内容"}' };
const entries = [entry, { ...entry, id: 2, group: "image", model: "GPT-Image", url: "https://api.example/v1/images/generations", request_target: "/v1/images/generations", request_body: '{"model":"GPT-Image","prompt":"生成一只玫瑰马"}', response_status: 200, response_status_line: "200 OK", response_body: '{"data":[{"url":"https://media.example/image.png"}]}', duration_ms: 1323 }, { ...entry, id: 3, group: "", model: "", method: "GET", url: "https://api.example/api/user/self", request_target: "/api/user/self", request_body: "", request_content_length: undefined, duration_ms: 307 }];
entries[1].created_at = "2026-01-01T00:00:00.999999999Z";
entries[2].created_at = "2026-01-01T00:01:00Z";
try {
    const source = resolve(fixture, "entry.tsx");
    await Bun.write(source, `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {App,ConfigProvider,theme} from 'antd';
        import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
        import {AppModal} from '@/components/ui/product/app-modal';
        import {HubAccountDiagnostics} from '@/integrations/aihubkit/account-diagnostics';
        import {setHubSession} from '@/integrations/aihubkit/api';
        import '@/styles/globals.css';
        setHubSession('fixture-session');
        const params=new URLSearchParams(location.search), mode=params.get('mode')||'saved', dark=params.has('dark');
        document.documentElement.classList.toggle('dark',dark);
        window.saves=[];
        if(mode!=='browser') window.go={main:{DesktopApp:{SaveOwnedArtifact:async(name,bytes)=>{
            window.saves.push({name,bytes}); if(mode==='error')throw new Error('磁盘写入失败');return mode!=='cancelled';
        }}}};
        createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><ConfigProvider theme={{algorithm:dark?theme.darkAlgorithm:theme.defaultAlgorithm}}><App><AppModal open title="账号问题诊断" footer={null} width={760}><HubAccountDiagnostics scope="fixture"/></AppModal></App></ConfigProvider></QueryClientProvider>);
    `);
    await build({ configFile: false, root: web, publicDir: false, logLevel: "warn", plugins: [react()], resolve: { alias: { "@": resolve(web, "src") } },
        define: { __APP_VERSION__: '"v0.0.0"', __BEEFTV_HEAVY_MEDIA_ENABLED__: "false" },
        build: { outDir: resolve(fixture, "dist"), minify: false, rollupOptions: { input: source, output: { inlineDynamicImports: true, entryFileNames: "fixture.js", assetFileNames: "[name][extname]" } } } });
    const script = await readFile(resolve(fixture, "dist/fixture.js"));
    const css = await readFile(resolve(fixture, "dist/entry.css"));
    let details = 0;
    let retention = 500;
    server = createServer(async (req, res) => {
        const path = new URL(req.url, "http://localhost").pathname;
        if (path.startsWith("/api/")) {
            assert.equal(req.headers['x-aihubkit-session'], 'fixture-session');
            res.setHeader("Content-Type", "application/json");
            if (path.endsWith("/settings")) {
                if (req.method === "PUT") {
                    let body = "";
                    for await (const chunk of req) body += chunk;
                    retention = JSON.parse(body).retention;
                }
                res.end(JSON.stringify({ code: 0, data: { retention } })); return;
            }
            if (path.endsWith("/export")) {
                const query = new URL(req.url, "http://localhost").searchParams;
                const filtered = entries.filter(row => (!query.has("group") || row.group === query.get("group")) && (!query.has("model") || row.model === query.get("model")) && (!query.has("start_time") || Date.parse(row.created_at) >= Date.parse(query.get("start_time"))) && (!query.has("end_time") || Date.parse(row.created_at) <= Date.parse(query.get("end_time"))));
                res.end(JSON.stringify({ format: "aihubkit-api-diagnostics/v1", entries: filtered })); return;
            }
            if (path.endsWith("/1")) { details++; res.end(JSON.stringify({ code: 0, data: entry })); return; }
            const summaries = entries.map(({ request_headers, request_body, response_headers, response_body, ...summary }) => summary);
            res.end(JSON.stringify({ code: 0, data: summaries }));
        } else if (path === "/fixture.js") { res.setHeader("Content-Type", "application/javascript"); res.end(script); }
        else if (path === "/fixture.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
        else { res.setHeader("Content-Type", "text/html"); res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
    for (const dark of [false, true]) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        const before = details;
        await page.goto(base + (dark ? "/?dark" : "/"));
        await page.getByRole("button", { name: "查看报文", exact: true }).first().waitFor();
        await page.getByRole("cell", { name: "0.123 秒", exact: true }).waitFor();
        assert.equal(details, before);
        const startPicker = page.getByPlaceholder("开始时间", { exact: true });
        const endPicker = page.getByPlaceholder("结束时间", { exact: true });
        await startPicker.click();
        for (const preset of ["今天", "昨天", "近 7 天", "本周", "近 30 天"]) await page.getByText(preset, { exact: true }).waitFor();
        if (!dark) await page.screenshot({ path: resolve(screenshots, "range-picker.png"), fullPage: true, animations: "disabled" });
        await page.keyboard.press("Escape");
        const limit = dark ? 50000 : 10;
        await page.getByLabel("保留日志条数", { exact: true }).fill(String(limit));
        await page.getByRole("button", { name: "保存设置", exact: true }).click();
        await page.getByText(`已保存：保留最近 ${limit} 条日志`, { exact: true }).waitFor();
        await page.reload();
        await page.getByLabel("保留日志条数", { exact: true }).waitFor();
        assert.equal(await page.getByLabel("保留日志条数", { exact: true }).inputValue(), String(limit));
        assert.equal(await page.getByRole("combobox", { name: "导出格式", exact: true }).count(), 0);
        await page.getByRole("button", { name: "导出诊断日志", exact: true }).click();
        await page.getByRole("dialog", { name: "导出诊断日志", exact: true }).waitFor();
        assert.equal(await page.getByRole("radio", { name: /HTML 报告/ }).isChecked(), true);
        assert.equal((await page.evaluate(() => window.saves)).length, 0);
        await page.getByRole("radio", { name: /Excel 表格/ }).check();
        assert.equal((await page.evaluate(() => window.saves)).length, 0);
        await page.getByRole("dialog", { name: "导出诊断日志", exact: true }).screenshot({ path: resolve(screenshots, `export-dialog-${dark ? "dark" : "light"}.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "导出诊断日志", exact: true }).waitFor({ state: "hidden" });
        await startPicker.fill(localMinute(entry.created_at));
        await startPicker.press("Enter");
        await endPicker.fill(localMinute(entry.created_at));
        await endPicker.press("Enter");
        assert.equal(await page.getByText("显示 3 / 3 条", { exact: true }).count(), 1);
        await page.getByRole("button", { name: "查询日志", exact: true }).click();
        await page.getByText("显示 2 / 3 条", { exact: true }).waitFor();
        await page.getByRole("dialog", { name: "账号问题诊断", exact: true }).screenshot({ path: resolve(screenshots, `filters-${dark ? "dark" : "light"}.png`), animations: "disabled" });
        await page.getByRole("button", { name: "导出筛选日志", exact: true }).click();
        await page.getByText("导出范围：当前筛选结果，约 2 条。", { exact: true }).waitFor();
        await page.getByRole("radio", { name: /TXT 纯文本/ }).check();
        await page.getByRole("button", { name: "开始导出", exact: true }).click();
        await page.getByText("诊断日志已保存到所选位置", { exact: true }).waitFor();
        const timed = Buffer.from((await page.evaluate(() => window.saves))[0].bytes, "base64").toString("utf8");
        assert.match(timed, /共 2 条/);
        assert.match(timed, /===== 日志 #1 =====/);
        assert.match(timed, /===== 日志 #2 =====/);
        assert.doesNotMatch(timed, /===== 日志 #3 =====/);
        await page.getByRole("button", { name: "清空筛选", exact: true }).click();
        await page.evaluate(() => { window.saves = []; });
        const groupFilter = page.getByRole("combobox", { name: "筛选分组", exact: true });
        const modelFilter = page.getByRole("combobox", { name: "筛选模型", exact: true });
        await modelFilter.click();
        await modelFilter.fill("sEeD");
        await page.locator(".ant-select-item-option-content").filter({ hasText: /^Seedance-2$/ }).click();
        assert.equal(await page.getByRole("button", { name: "查看报文", exact: true }).count(), 3);
        await groupFilter.fill("官");
        await page.locator(".ant-select-item-option-content").filter({ hasText: /^video_官key$/ }).click();
        await page.getByRole("button", { name: "查询日志", exact: true }).click();
        await page.getByText("显示 1 / 3 条", { exact: true }).waitFor();
        await page.getByRole("button", { name: "导出筛选日志", exact: true }).click();
        await page.getByText("导出范围：当前筛选结果，约 1 条。", { exact: true }).waitFor();
        await page.getByRole("radio", { name: /TXT 纯文本/ }).check();
        await page.getByRole("button", { name: "开始导出", exact: true }).click();
        await page.getByText("诊断日志已保存到所选位置", { exact: true }).waitFor();
        let filteredSaves = await page.evaluate(() => window.saves);
        let filteredText = Buffer.from(filteredSaves[0].bytes, "base64").toString("utf8");
        assert.match(filteredText, /共 1 条/);
        assert.match(filteredText, /===== 日志 #1 =====/);
        assert.doesNotMatch(filteredText, /===== 日志 #[23] =====/);
        await page.getByRole("button", { name: "清空筛选", exact: true }).click();
        await page.getByText("显示 3 / 3 条", { exact: true }).waitFor();
        await groupFilter.fill("未关联");
        await page.locator(".ant-select-item-option-content").filter({ hasText: /^未关联分组$/ }).click();
        await page.getByRole("button", { name: "查询日志", exact: true }).click();
        await page.getByText("显示 1 / 3 条", { exact: true }).waitFor();
        await page.getByRole("button", { name: "导出筛选日志", exact: true }).click();
        await page.getByRole("radio", { name: /TXT 纯文本/ }).check();
        await page.getByRole("button", { name: "开始导出", exact: true }).click();
        await page.getByText("诊断日志已保存到所选位置", { exact: true }).waitFor();
        filteredSaves = await page.evaluate(() => window.saves);
        filteredText = Buffer.from(filteredSaves[1].bytes, "base64").toString("utf8");
        assert.match(filteredText, /共 1 条/);
        assert.match(filteredText, /===== 日志 #3 =====/);
        assert.doesNotMatch(filteredText, /===== 日志 #[12] =====/);
        await page.getByRole("button", { name: "清空筛选", exact: true }).click();
        await page.evaluate(() => { window.saves = []; });
        await page.getByRole("button", { name: "查看报文", exact: true }).first().click();
        await page.getByRole("heading", { name: "响应", exact: true }).waitFor();
        assert.match(await page.getByRole("dialog", { name: "HTTP 报文详情" }).innerText(), /完整响应错误内容/);
        const dialog = page.getByRole("dialog", { name: "HTTP 报文详情" });
        await page.getByRole("heading", { name: "请求", exact: true }).waitFor();
        assert.equal(await dialog.getByRole("tab").count(), 0);
        assert.match(await dialog.innerText(), /POST \/v1\/generate HTTP\/1\.1/);
        assert.match(await dialog.innerText(), /Authorization: Bearer fixture-key/);
        assert.match(await dialog.innerText(), /Host: api.example/);
        assert.match(await dialog.innerText(), /HTTP\/1\.1 422 Unprocessable Entity/);
        assert.match(await dialog.innerText(), /耗时：0\.123 秒/);
        assert.match(await dialog.innerText(), /完整请求内容/);
        assert.match(await dialog.innerText(), /Bearer fixture-key/);
        assert.match(await dialog.getByLabel("请求 HTTP 报文").innerText(), /\{\n  "prompt": "完整请求内容"\n\}/);
        assert.match(await dialog.getByLabel("响应 HTTP 报文").innerText(), /\{\n  "error": "完整响应错误内容"\n\}/);
        const requestMessage = await dialog.getByLabel("请求 HTTP 报文").innerText();
        const responseMessage = await dialog.getByLabel("响应 HTTP 报文").innerText();
        await dialog.screenshot({ path: resolve(screenshots, `details-${dark ? "dark" : "light"}.png`), animations: "disabled" });
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await page.getByRole("button", { name: "导出诊断日志", exact: true }).click();
        await page.getByRole("radio", { name: /TXT 纯文本/ }).check();
        await page.getByRole("button", { name: "开始导出", exact: true }).click();
        await page.getByText("诊断日志已保存到所选位置", { exact: true }).waitFor();
        const saves = await page.evaluate(() => window.saves);
        assert.equal(saves[0].name, "aihubkit-diagnostics.txt");
        const text = Buffer.from(saves[0].bytes, "base64").toString("utf8").replaceAll("\r\n", "\n");
        assert.match(text, /共 3 条/);
        assert.ok(text.includes(requestMessage.replaceAll("\r\n", "\n")));
        assert.ok(text.includes(responseMessage.replaceAll("\r\n", "\n")));
        assert.match(text, /耗时：0\.123 秒/);
        assert.deepEqual(errors, []);
        await page.close();
    }
    for (const [mode, expected] of [["cancelled", "已取消导出"], ["error", "磁盘写入失败"]]) {
        const page = await browser.newPage();
        await page.goto(`${base}/?mode=${mode}`);
        await page.getByRole("button", { name: "导出诊断日志", exact: true }).click();
        await page.getByRole("radio", { name: /HTML 报告/ }).check();
        await page.getByRole("button", { name: "开始导出", exact: true }).click();
        await page.getByText(expected, { exact: true }).waitFor();
        assert.equal(await page.getByText("诊断日志已保存到所选位置", { exact: true }).count(), 0);
        await page.close();
    }
    const page = await browser.newPage();
    page.on("pageerror", error => console.log("Browser export page error:", error.message));
    await page.goto(`${base}/?mode=browser`);
    console.log("Checking HTML browser download");
    let downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出诊断日志", exact: true }).click();
    await page.getByRole("radio", { name: /HTML 报告/ }).check();
    await page.getByRole("button", { name: "开始导出", exact: true }).click();
    const htmlDownload = await downloaded;
    assert.equal(htmlDownload.suggestedFilename(), "aihubkit-diagnostics.html");
    const htmlPath = resolve(screenshots, "export-preview.html");
    await Bun.write(htmlPath, await readFile(await htmlDownload.path()));
    const report = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await report.goto(pathToFileURL(htmlPath).href);
    assert.equal(await report.locator("details[data-log]").count(), 3);
    assert.equal(await report.locator("details[open]").count(), 0);
    await report.screenshot({ path: resolve(screenshots, "export-collapsed.png") });
    await report.locator("summary").first().click();
    assert.equal(await report.locator("details[open]").count(), 1);
    assert.match(await report.getByLabel("请求 HTTP 报文").first().innerText(), /\{\n  "prompt": "完整请求内容"\n\}/);
    await report.screenshot({ path: resolve(screenshots, "export-expanded.png") });
    await report.getByLabel("搜索日志").fill("gPt-ImAgE");
    await report.getByText("显示 1 / 3 条", { exact: true }).waitFor();
    assert.equal(await report.locator("details[data-log]:visible").count(), 1);
    await report.getByRole("button", { name: "展开全部", exact: true }).click();
    assert.equal(await report.locator("details[data-log]:visible[open]").count(), 1);
    await report.getByRole("button", { name: "收起全部", exact: true }).click();
    assert.equal(await report.locator("details[open]").count(), 0);
    await report.getByLabel("搜索日志").fill("no-matching-log");
    await report.getByText("显示 0 / 3 条", { exact: true }).waitFor();
    await report.getByRole("button", { name: "清空筛选", exact: true }).click();
    await report.getByLabel("开始时间", { exact: true }).fill(localSecond(entry.created_at));
    await report.getByLabel("结束时间", { exact: true }).fill(localSecond(entry.created_at));
    await report.getByText("显示 2 / 3 条", { exact: true }).waitFor();
    await report.getByLabel("筛选分组", { exact: true }).fill("ViDeO");
    await report.getByLabel("筛选模型", { exact: true }).fill("sEeD");
    await report.getByText("显示 1 / 3 条", { exact: true }).waitFor();
    await report.screenshot({ path: resolve(screenshots, "export-filtered.png") });
    await report.getByLabel("开始时间", { exact: true }).fill(localSecond(entries[2].created_at));
    await report.getByRole("alert").waitFor();
    await report.getByText("显示 0 / 3 条", { exact: true }).waitFor();
    await report.getByRole("button", { name: "清空筛选", exact: true }).click();
    await report.getByLabel("结束时间", { exact: true }).fill(localSecond(entry.created_at));
    await report.getByText("显示 2 / 3 条", { exact: true }).waitFor();
    await report.getByRole("button", { name: "清空筛选", exact: true }).click();
    await report.getByLabel("筛选分组", { exact: true }).fill("未关联分组");
    await report.getByText("显示 1 / 3 条", { exact: true }).waitFor();
    await report.getByRole("button", { name: "清空筛选", exact: true }).click();
    await report.getByText("显示 3 / 3 条", { exact: true }).waitFor();
    await report.setContent(diagnosticHTMLExport([{ ...entry, response_body: '{"text":"</pre><script>window.injected=true</script>"}' }]));
    assert.equal(await report.evaluate(() => window.injected), undefined);
    await report.locator("summary").click();
    assert.match(await report.getByLabel("响应 HTTP 报文").innerText(), /<script>window.injected=true<\/script>/);
    await report.close();
    await page.bringToFront();
    console.log("Checking TXT browser download");
    downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: /导出诊断日志$/ }).click();
    await page.getByRole("radio", { name: /TXT 纯文本/ }).check();
    await page.getByRole("button", { name: "开始导出", exact: true }).click();
    const download = await downloaded;
    assert.equal(download.suggestedFilename(), "aihubkit-diagnostics.txt");
    const downloadedText = await readFile(await download.path(), "utf8");
    assert.match(downloadedText, /共 3 条/);
    assert.match(downloadedText, /请求\r\nPOST \/v1\/generate HTTP\/1\.1/);
    assert.match(downloadedText, /\{\n  "prompt": "完整请求内容"\n\}/);
    assert.match(downloadedText, /响应\r\nHTTP\/1\.1 422 Unprocessable Entity/);
    assert.match(downloadedText, /分组：video_官key · 模型：Seedance-2/);
    await Bun.write(resolve(screenshots, "export-preview.txt"), downloadedText);
    console.log("Checking Excel browser download");
    downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: /导出诊断日志$/ }).click();
    await page.getByRole("radio", { name: /Excel 表格/ }).check();
    await page.getByRole("button", { name: "开始导出", exact: true }).click();
    const excelDownload = await downloaded;
    assert.equal(excelDownload.suggestedFilename(), "aihubkit-diagnostics.xlsx");
    await Bun.write(resolve(screenshots, "export-preview.xlsx"), await readFile(await excelDownload.path()));
    const longEntry = { ...entry, request_body: '{"prompt":"' + '🚀'.repeat(20000) + '"}', response_body: Array.from({ length: 700 }, (_, index) => `line ${index}`).join("\n"), error: '=HYPERLINK("https://example.invalid")' };
    await Bun.write(resolve(screenshots, "export-long.xlsx"), await diagnosticSpreadsheetExport([longEntry]));
    await Bun.write(resolve(screenshots, "export-long-expected.json"), JSON.stringify(diagnosticHTTPMessages(longEntry)));
    await page.close();
    console.log("Diagnostics UI passed: retention settings/reload, message details, light/dark, native save/cancel/error and browser download.");
} catch (error) {
    for (const context of browser?.contexts() || []) for (const page of context.pages()) {
        console.log("Failure page:", page.url(), (await page.locator("body").innerText()).slice(-1800));
        console.log(await page.locator("body").ariaSnapshot());
    }
    throw error;
} finally {
    await browser?.close();
    server?.close();
    await rm(fixture, { recursive: true, force: true });
}
