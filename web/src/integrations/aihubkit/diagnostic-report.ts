import type { HubApiDiagnostic } from "./api";
import { diagnosticDuration, diagnosticHTTPMessages, diagnosticSummary } from "./http-message";
import { diagnosticTimeBound } from "./diagnostic-time";

const escapeHTML = (value: string) => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

export function diagnosticHTMLExport(entries: readonly HubApiDiagnostic[]) {
    const records = entries.map(entry => {
        const messages = diagnosticHTTPMessages(entry);
        return `<details data-log data-group="${escapeHTML(entry.group || "未关联分组")}" data-model="${escapeHTML(entry.model || "未标注模型")}" data-time="${new Date(entry.created_at).getTime()}">
<summary><span class="method">${escapeHTML(entry.method)}</span><span class="address">${escapeHTML(entry.url)}</span><span>${escapeHTML(entry.group || "未关联分组")}</span><span>${escapeHTML(entry.model || "未标注模型")}</span><span>${escapeHTML(String(entry.response_status || "连接失败"))}</span><span>${escapeHTML(diagnosticDuration(entry.duration_ms))}</span><time>${escapeHTML(new Date(entry.created_at).toLocaleString())}</time></summary>
<div class="messages"><p class="meta">日志 #${entry.id} · ${escapeHTML(diagnosticSummary(entry))}</p>${entry.error ? `<p class="error">${escapeHTML(entry.error)}</p>` : ""}
<h2>请求</h2><pre tabindex="0" aria-label="请求 HTTP 报文">${escapeHTML(messages.request)}</pre>
<h2>响应</h2><pre tabindex="0" aria-label="响应 HTTP 报文">${escapeHTML(messages.response)}</pre></div>
</details>`;
    }).join("\n");
    return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>aihubkit API 诊断日志</title><style>
:root{color-scheme:light dark;--page:#f5f6f8;--panel:#fff;--text:#202530;--muted:#626b7a;--line:#dce1e8;--code:#f7f8fa;--accent:#4f46e5}
@media(prefers-color-scheme:dark){:root{--page:#121316;--panel:#1d1f24;--text:#eceef3;--muted:#a6aebb;--line:#373c46;--code:#17191e;--accent:#aaa5ff}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--text);font:14px/1.6 system-ui,sans-serif}main{max-width:1280px;margin:auto;padding:32px 24px}h1{font-size:24px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 8px}.meta,time{color:var(--muted)}.toolbar{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:24px 0}input{min-width:220px;flex:1}input,button{font:inherit;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px}button,summary{cursor:pointer}input:focus-visible,button:focus-visible,summary:focus-visible,pre:focus-visible{outline:2px solid var(--accent);outline-offset:3px}details{background:var(--panel);border:1px solid var(--line);border-radius:10px;margin:12px 0}details[hidden]{display:none}summary{padding:16px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}summary::before{content:'▸';color:var(--muted)}details[open]>summary::before{content:'▾'}details[open]>summary{border-bottom:1px solid var(--line)}.method{font-weight:650;color:var(--accent)}.address{flex:1;min-width:220px;overflow-wrap:anywhere;font-family:ui-monospace,monospace}.messages{padding:0 20px 20px}.error{color:#d14a48}pre{margin:0;padding:16px;background:var(--code);border:1px solid var(--line);border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace}
.filters{align-items:flex-end;margin:12px 0}.filters label{display:flex;flex-direction:column;gap:4px;flex:1;min-width:200px}.filters input{min-width:0;width:100%}
</style></head><body><main><h1>aihubkit API 诊断日志</h1><p class="meta">共 ${entries.length} 条日志 · 点击一条记录，展开请求与响应报文。支持离线查看。</p>
<div class="toolbar"><input id="search" type="search" aria-label="搜索日志" placeholder="搜索接口、状态、模型或报文内容"><button id="expand" type="button">展开全部</button><button id="collapse" type="button">收起全部</button><span id="count" class="meta">显示 ${entries.length} / ${entries.length} 条</span></div>
<div class="toolbar filters">
<label>分组<input id="group" list="groups" aria-label="筛选分组" placeholder="全部分组，可输入搜索"><datalist id="groups"></datalist></label>
<label>模型<input id="model" list="models" aria-label="筛选模型" placeholder="全部模型，可输入搜索"><datalist id="models"></datalist></label>
<label>开始时间<input id="start" type="datetime-local" step="1" aria-label="开始时间"></label>
<label>结束时间<input id="end" type="datetime-local" step="1" aria-label="结束时间"></label>
<button id="reset" type="button">清空筛选</button></div>
<p class="meta">按本地时区筛选，包含开始和结束边界；结束时间包含该秒内的全部记录。筛选范围为本文件包含的日志。</p>
<p id="filter-error" role="alert" class="error" hidden>时间范围无效，开始时间不能晚于结束时间。</p>
${records || '<p class="meta">没有符合条件的诊断日志。</p>'}
</main><script>
const logs=Array.from(document.querySelectorAll('details[data-log]'));
const timeBound=${diagnosticTimeBound.toString()};
const search=document.getElementById('search'),group=document.getElementById('group'),model=document.getElementById('model'),start=document.getElementById('start'),end=document.getElementById('end');
const contents=new Map(logs.map(log=>[log,log.textContent.toLowerCase()]));
function options(id,values){const list=document.getElementById(id);list.replaceChildren();for(const value of Array.from(new Set(values)).sort()){const option=document.createElement('option');option.value=value;list.append(option);}}
options('groups',logs.map(log=>log.dataset.group));options('models',logs.map(log=>log.dataset.model));
function applyFilters(){const query=search.value.toLowerCase(),g=group.value.toLowerCase(),m=model.value.toLowerCase(),from=timeBound(start.value),to=timeBound(end.value,true);const invalid=(from!==undefined&&!Number.isFinite(from))||(to!==undefined&&!Number.isFinite(to))||(from!==undefined&&to!==undefined&&from>to);document.getElementById('filter-error').hidden=!invalid;let count=0;for(const log of logs){const time=Number(log.dataset.time);log.hidden=invalid||!contents.get(log).includes(query)||!log.dataset.group.toLowerCase().includes(g)||!log.dataset.model.toLowerCase().includes(m)||(from!==undefined&&time<from)||(to!==undefined&&time>to);if(!log.hidden)count++;}document.getElementById('count').textContent='显示 '+count+' / '+logs.length+' 条';}
for(const input of [search,model,start,end])input.addEventListener('input',applyFilters);
group.addEventListener('input',()=>{model.value='';options('models',logs.filter(log=>log.dataset.group.toLowerCase().includes(group.value.toLowerCase())).map(log=>log.dataset.model));applyFilters();});
document.getElementById('reset').addEventListener('click',()=>{for(const input of [search,group,model,start,end])input.value='';options('models',logs.map(log=>log.dataset.model));applyFilters();});
document.getElementById('expand').addEventListener('click',()=>{for(const log of logs)if(!log.hidden)log.open=true;});
document.getElementById('collapse').addEventListener('click',()=>{for(const log of logs)log.open=false;});
</script></body></html>`;
}
