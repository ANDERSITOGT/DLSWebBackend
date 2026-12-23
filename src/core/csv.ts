function valorCsv(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  return typeof value === "string" && /^[=+\-@]/.test(text) ? `'${text}` : text;
}

export function serializarCsv(headers: string[], rows: unknown[][]): string {
  const celda = (value: unknown) => `"${valorCsv(value).replace(/"/g, '""')}"`;
  return `\uFEFF${[headers, ...rows].map((row) => row.map(celda).join(",")).join("\r\n")}`;
}
