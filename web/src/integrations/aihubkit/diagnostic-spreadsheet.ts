import { createZip } from "@/lib/zip";
import type { HubApiDiagnostic } from "./api";
import { diagnosticHTTPMessages } from "./http-message";

type Cell = string | number;
const spreadsheetType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const headers = ["日志编号", "时间", "方法", "接口", "分组", "模型", "状态", "耗时（秒）", "请求字节数", "响应字节数", "报文分段（按序拼接）", "请求报文", "响应报文", "传输错误"];

function xml(value: string) {
    return value.replace(/_x[0-9a-f]{4}_/gi, match => "_x005F_" + match.slice(1))
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, character => `_x${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`)
        .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;");
}

function cellParts(value: Cell): Cell[] {
    if (typeof value === "number" || value === "") return [value];
    const parts: string[] = [];
    // Excel limits cell text to 32,767 UTF-16 units and 253 line feeds.
    for (let start = 0; start < value.length;) {
        let end = start, lines = 0;
        while (end < value.length) {
            const width = value.codePointAt(end)! > 0xffff ? 2 : 1;
            if (end - start + width > 32767 || (value[end] === "\n" && lines === 253)) break;
            if (value[end] === "\n") lines++;
            end += width;
        }
        parts.push(value.slice(start, end));
        start = end;
    }
    return parts;
}

function rowXML(cells: Cell[], row: number) {
    return `<row r="${row}" ht="${row === 1 ? 32 : 60}" customHeight="1">` + cells.map((value, column) => {
        const ref = `${String.fromCharCode(65 + column)}${row}`;
        const style = row === 1 ? 1 : column === 7 ? 3 : 2;
        return typeof value === "number" && Number.isFinite(value)
            ? `<c r="${ref}" s="${style}"><v>${value}</v></c>`
            : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(String(value))}</t></is></c>`;
    }).join("") + "</row>";
}

export async function diagnosticSpreadsheetExport(entries: readonly HubApiDiagnostic[]) {
    const sheets: string[][] = [[rowXML(headers, 1)]];
    for (const entry of entries) {
        const messages = diagnosticHTTPMessages(entry);
        const values: Cell[] = [entry.id, new Date(entry.created_at).toLocaleString(), entry.method, entry.url, entry.group || "未关联分组", entry.model || "未标注模型", entry.response_status || "连接失败", entry.duration_ms / 1000, entry.request_body_bytes, entry.response_body_bytes, "", messages.request, messages.response, entry.error || ""];
        const chunks = values.map(cellParts);
        const count = Math.max(...chunks.map(parts => parts.length));
        for (let part = 0; part < count; part++) {
            let sheet = sheets[sheets.length - 1];
            if (sheet.length === 1048576) { sheet = [rowXML(headers, 1)]; sheets.push(sheet); }
            const cells = chunks.map((parts, column) => parts[part] ?? (column < 10 && parts.length === 1 ? parts[0] : ""));
            cells[10] = `${part + 1}/${count}`;
            sheet.push(rowXML(cells, sheet.length + 1));
        }
    }
    const files = sheets.map((rows, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${namespace}"><sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>${[12, 24, 10, 48, 22, 28, 14, 14, 16, 16, 18, 85, 85, 48].map((width, column) => `<col min="${column + 1}" max="${column + 1}" width="${width}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData><autoFilter ref="A1:N${rows.length}"/></worksheet>` }));
    const sheetList = sheets.map((_, index) => `<sheet name="诊断日志${index ? index + 1 : ""}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("");
    const relationships = sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("");
    files.push(
        { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>` },
        { name: "_rels/.rels", data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
        { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheetList}</sheets></workbook>` },
        { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
        { name: "xl/styles.xml", data: `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="${namespace}"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.000"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF243247"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    );
    const archive = await createZip(files);
    return archive.slice(0, archive.size, spreadsheetType);
}
