/**
 * CSV 导出：Excel 直接双击打开中文不乱码，靠的是 UTF-8 BOM + CRLF 行尾。
 * 单元格里出现逗号、引号、换行时按 RFC 4180 加引号转义。
 */
export type CsvCell = string | number;

function cell(value: CsvCell): string {
  // 数字原样输出；文本以防注入的方式处理：以 = + - @ 开头的单元格 Excel 会当公式执行
  if (typeof value === "number") return String(value);
  const text = String(value ?? "");
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export function csvResponse(rows: CsvCell[][], fileName: string, asciiName: string): Response {
  const body = `\uFEFF${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "no-store",
    },
  });
}
