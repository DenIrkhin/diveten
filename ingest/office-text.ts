import { inflateRawSync } from "node:zlib";

// Turns an Excel workbook (.xlsx) or a Word document (.docx) into the text `parseBooklet` reads:
// one line per row or paragraph, cells apart by three spaces and, in a sheet, padded to their
// column, so that side-by-side lists stay side by side. A line of cells (a sheet's row, a table's
// row) starts with `\v`. Each sheet starts a page. Only what a reader sees is read: hidden sheets,
// rows and columns are left out. Formulas are taken as last computed, and a date cell prints as
// `May 3, 2019`.

/** Longest one file inside the zip may unpack to. */
const MAX_PART_BYTES = 32 * 1024 * 1024;
/** Widest a column is padded to; a longer cell pushes its own row only. */
const MAX_COLUMN_WIDTH = 40;
/** Columns past this one (`IV`, the last of an old sheet) are not read. */
const MAX_COLUMNS = 256;

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;

/** Whether the bytes start as a zip file does, as both formats are. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Reads one named file of the zip as UTF-8; null when it holds no such file. */
type ReadPart = (name: string) => string | null;

function openZip(bytes: Uint8Array): ReadPart {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== END_OF_DIRECTORY) end--;
  if (end < 0) throw new Error("Not a zip file: no end of directory");
  const decoder = new TextDecoder();
  const entries = new Map<string, number>();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== CENTRAL_HEADER) throw new Error("Broken zip directory");
    const nameLength = view.getUint16(at + 28, true);
    entries.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), at);
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return (name) => {
    const entry = entries.get(name);
    if (entry === undefined) return null;
    const method = view.getUint16(entry + 10, true);
    const size = view.getUint32(entry + 20, true);
    const local = view.getUint32(entry + 42, true);
    if (view.getUint32(local, true) !== LOCAL_HEADER) throw new Error("Broken zip entry");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) return decoder.decode(data);
    if (method !== 8) throw new Error(`Zip method ${method} is not read`);
    return decoder.decode(inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES }));
  };
}

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const decodeXml = (text: string): string =>
  text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (_, hex, dec, name) =>
    name === undefined
      ? String.fromCodePoint(Number.parseInt(hex ?? dec, hex === undefined ? 10 : 16))
      : NAMED[name],
  );

/** The text of every `<t>` (or `<w:t>`) element inside a piece of XML. */
function textOf(xml: string): string {
  let text = "";
  for (const match of xml.matchAll(/<(?:w:)?t(?:\s[^>]*)?>([^<]*)</g)) text += match[1];
  return decodeXml(text);
}

/** One line of a cell's value, its inner runs of space collapsed. */
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** `A` is column 0, `AA` is column 26. */
function columnOf(reference: string): number {
  let column = 0;
  for (const letter of reference) {
    const value = letter.charCodeAt(0) - 64;
    if (value < 1 || value > 26) break;
    column = column * 26 + value;
  }
  return column - 1;
}

// Excel's built-in number formats that print a date; times of day alone are left as numbers.
const DATE_FORMATS: ReadonlySet<number> = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);

/** The indexes of the cell styles that print a date. */
function dateStyles(styles: string): ReadonlySet<number> {
  const custom = new Set<number>();
  for (const format of styles.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = /\bnumFmtId="(\d+)"/.exec(format[0])?.[1];
    const code = /\bformatCode="([^"]*)"/.exec(format[0])?.[1];
    // Text in quotes or brackets is not a date part: `0" days"`, `[Red]0.00`.
    if (
      id !== undefined &&
      code !== undefined &&
      /[dy]/i.test(code.replace(/&quot;.*?&quot;|\[[^\]]*\]|\\./g, ""))
    ) {
      custom.add(Number(id));
    }
  }
  const dated = new Set<number>();
  const formats = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "";
  for (const [index, style] of [...formats.matchAll(/<xf\b[^>]*>/g)].entries()) {
    const id = Number(/\bnumFmtId="(\d+)"/.exec(style[0])?.[1] ?? 0);
    if (DATE_FORMATS.has(id) || custom.has(id)) dated.add(index);
  }
  return dated;
}

const DATE_TEXT = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

/** What the sheets of a workbook share. */
interface Workbook {
  strings: readonly string[];
  dated: ReadonlySet<number>;
  /** The day serial numbers count from, in milliseconds. */
  epoch: number;
}

function cellValue(attributes: string, body: string, book: Workbook): string {
  const type = /\bt="(\w+)"/.exec(attributes)?.[1] ?? "n";
  if (type === "inlineStr") return oneLine(textOf(body));
  const value = /<v>([^<]*)<\/v>/.exec(body)?.[1];
  if (value === undefined || type === "e") return "";
  if (type === "s") return book.strings[Number(value)] ?? "";
  if (type === "str") return oneLine(decodeXml(value));
  const style = Number(/\bs="(\d+)"/.exec(attributes)?.[1] ?? 0);
  // A value under 1 is a time of day, whatever its format says.
  if (book.dated.has(style) && Number(value) >= 1) {
    return DATE_TEXT.format(book.epoch + Math.floor(Number(value)) * 86_400_000);
  }
  // A computed sum is stored with its binary tail (`308.79999999999995`).
  return String(Number(Number(value).toFixed(3)));
}

/** The rows of one sheet, each cell padded to its column's width. */
function sheetLines(xml: string, book: Workbook): string[] {
  const hidden = new Set<number>();
  for (const range of xml.matchAll(/<col\b[^>]*>/g)) {
    if (!/\bhidden="(?:1|true)"/.test(range[0])) continue;
    const min = Number(/\bmin="(\d+)"/.exec(range[0])?.[1]);
    const max = Number(/\bmax="(\d+)"/.exec(range[0])?.[1]);
    for (let column = min; column <= Math.min(max, MAX_COLUMNS); column++) hidden.add(column - 1);
  }
  const rows: string[][] = [];
  const widths: number[] = [];
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (/\bhidden="(?:1|true)"/.test(row[1])) continue;
    const cells: string[] = [];
    for (const cell of (row[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const reference = /\br="([A-Z]+)\d+"/.exec(cell[1])?.[1];
      const column = reference === undefined ? cells.length : columnOf(reference);
      if (column >= MAX_COLUMNS || hidden.has(column)) continue;
      const value = cellValue(cell[1], cell[2] ?? "", book);
      if (value === "") continue;
      cells[column] = value;
      widths[column] = Math.max(widths[column] ?? 0, Math.min(value.length, MAX_COLUMN_WIDTH));
    }
    rows.push(cells);
  }
  return rows.map((cells) => {
    let line = "";
    // A column no row fills takes no width.
    for (let column = 0; column < widths.length; column++) {
      if (widths[column] !== undefined)
        line += `${(cells[column] ?? "").padEnd(widths[column])}   `;
    }
    return line.trimEnd();
  });
}

function workbookText(part: ReadPart, workbook: string): string {
  const shared: string[] = [];
  // An empty item (`<si/>`) still takes its number.
  for (const item of (part("xl/sharedStrings.xml") ?? "").matchAll(
    /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g,
  )) {
    // `rPh` holds a phonetic reading of the cell, not its text.
    shared.push(oneLine(textOf((item[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, ""))));
  }
  const book: Workbook = {
    strings: shared,
    dated: dateStyles(part("xl/styles.xml") ?? ""),
    // A workbook from an old Mac counts from 1904.
    epoch: /\bdate1904="(?:1|true)"/.test(workbook) ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30),
  };
  const targets = new Map<string, string>();
  for (const link of (part("xl/_rels/workbook.xml.rels") ?? "").matchAll(
    /<Relationship\b[^>]*>/g,
  )) {
    const id = /\bId="([^"]+)"/.exec(link[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(link[0])?.[1];
    if (id !== undefined && target !== undefined) targets.set(id, target);
  }
  const pages: string[] = [];
  for (const sheet of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    // A hidden sheet is a working copy, not a published list.
    if (/\bstate="(?:hidden|veryHidden)"/.test(sheet[0])) continue;
    const target = targets.get(/\br:id="([^"]+)"/.exec(sheet[0])?.[1] ?? "");
    if (target === undefined) continue;
    const xml = part(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    if (xml !== null) {
      pages.push(
        sheetLines(xml, book)
          .map((line) => `\v${line}`)
          .join("\n"),
      );
    }
  }
  return pages.join("\n\f");
}

/** A document's paragraphs as lines, and each table row as one line of its cells. */
function documentText(xml: string): string {
  const lines: string[] = [];
  for (const block of xml.matchAll(
    /<w:tr\b[\s\S]*?<\/w:tr>|<w:p\b[^>]*?(?:\/>|>[\s\S]*?<\/w:p>)/g,
  )) {
    const text = block[0].startsWith("<w:tr")
      ? `\v${[...block[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)]
          .map((cell) => oneLine(textOf(cell[0].replace(/<\/w:p>/g, "<w:t> </w:t></w:p>"))))
          .filter((cell) => cell !== "")
          .join("   ")}`
      : textOf(block[0].replace(/<w:tab\/>/g, "<w:t>\t</w:t>"));
    lines.push(text);
  }
  return lines.join("\n");
}

/** The text of an `.xlsx` or `.docx` file. Throws on any other zip. */
export function officeText(bytes: Uint8Array): string {
  const part = openZip(bytes);
  const workbook = part("xl/workbook.xml");
  if (workbook !== null) return workbookText(part, workbook);
  const document = part("word/document.xml");
  if (document !== null) return documentText(document);
  throw new Error("Not a workbook or a document");
}
