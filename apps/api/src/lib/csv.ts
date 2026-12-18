export function parseCsv(text: string): Array<Record<string, string>> {
  const lines: string[][] = [];
  let current: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      current.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      current.push(field.trim());
      if (current.some((cell) => cell.length > 0)) {
        lines.push(current);
      }
      current = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || current.length > 0) {
    current.push(field.trim());
    if (current.some((cell) => cell.length > 0)) {
      lines.push(current);
    }
  }

  const header = lines[0];
  if (!header) return [];
  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < lines.length; r++) {
    const vals = lines[r] ?? [];
    const obj: Record<string, string> = {};
    for (let c = 0; c < header.length; c++) {
      const key = header[c];
      if (key) obj[key] = vals[c] ?? '';
    }
    rows.push(obj);
  }
  return rows;
}

export function sanitizeCsvCell(value: unknown): string {
  const str = value == null ? '' : String(value);
  const neutralized = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}
