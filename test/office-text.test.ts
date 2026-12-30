import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { downloadPdf, extractResultsText } from "../ingest/index.ts";
import { officeText } from "../ingest/office-text.ts";
import { extractPdfLinksFromHtml } from "../ingest/sources.ts";
import { parseBooklet } from "../src/parsers/parse-booklet.ts";

/** A zip of the given files, each deflated; checksums are left zero, as nothing reads them. */
function zip(files: Record<string, string>): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content));
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(name.length, 26);
    local.push(head, Buffer.from(name), data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** A workbook whose cells are the given rows: strings shared, numbers as values. */
function workbook(sheets: Array<{ rows: Array<Array<string | number>>; hidden?: true }>) {
  const shared: string[] = [];
  const files: Record<string, string> = {};
  let listed = "";
  let links = "";
  for (const [index, sheet] of sheets.entries()) {
    const rows = sheet.rows.map((row, r) => {
      const cells = row.map((value, c) => {
        if (value === "") return "";
        const at = `${String.fromCharCode(65 + c)}${r + 1}`;
        if (typeof value === "number") return `<c r="${at}"><v>${value}</v></c>`;
        shared.push(value);
        return `<c r="${at}" t="s"><v>${shared.length - 1}</v></c>`;
      });
      return `<row r="${r + 1}">${cells.join("")}</row>`;
    });
    files[`xl/worksheets/sheet${index + 1}.xml`] =
      `<worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`;
    listed += `<sheet name="S${index}" ${sheet.hidden ? 'state="hidden" ' : ""}r:id="r${index}"/>`;
    links += `<Relationship Id="r${index}" Target="worksheets/sheet${index + 1}.xml"/>`;
  }
  files["xl/workbook.xml"] = `<workbook><sheets>${listed}</sheets></workbook>`;
  files["xl/_rels/workbook.xml.rels"] = `<Relationships>${links}</Relationships>`;
  files["xl/sharedStrings.xml"] =
    `<sst>${shared.map((s) => `<si><t>${s.replace(/&/g, "&amp;")}</t></si>`).join("")}</sst>`;
  return zip(files);
}

describe("spreadsheet and document results", () => {
  test("reads the visible sheets of a workbook, side-by-side tables apart", () => {
    const header = ["Name", "Club", "Score", "Place", "", "Name", "Club", "Score", "Place"];
    const text = officeText(
      workbook([
        {
          rows: [
            ["Sample Riptech & Friends 2019"],
            ["Girls E 1m", "", "", "", "", "Girls E 3m"],
            header,
            ["Anna Example", "RIP", 208.79999999999995, 1, "", "Bea Sample", "KEL", 190.5, 1],
            ["Bea Sample", "KEL", 180, 2, "", "Anna Example", "RIP", 150.25, 2],
          ],
        },
        { rows: [["Girls E 1m"], header, ["Hidden Draft", "X", 1.5, 1]], hidden: true },
      ]),
    );
    const booklet = parseBooklet(text);

    expect(booklet.problems).toEqual([]);
    expect(booklet.meet.name).toBe("Sample Riptech & Friends 2019");
    expect(
      booklet.events.map((e) => [e.apparatus, e.entries.map((x) => [x.divers[0], x.total])]),
    ).toEqual([
      [
        "1m",
        [
          ["Anna Example", 208.8],
          ["Bea Sample", 180],
        ],
      ],
      [
        "3m",
        [
          ["Bea Sample", 190.5],
          ["Anna Example", 150.25],
        ],
      ],
    ]);
  });

  test("leaves hidden rows and columns, prints date cells, keeps empty shared strings", () => {
    const sheet =
      '<cols><col min="2" max="2" hidden="1"/></cols><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>1</v></c><c r="C1" s="1"><v>43588</v></c></row>' +
      '<row r="2" hidden="1"><c r="A2" t="s"><v>2</v></c></row>' +
      '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>7</v></c><c r="C3"><v>12.5</v></c></row>' +
      "</sheetData>";
    const text = officeText(
      zip({
        "xl/workbook.xml": '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="r1" Target="s.xml"/></Relationships>',
        "xl/sharedStrings.xml":
          "<sst><si/><si><t>Sample Meet</t></si><si><t>Anna Example</t></si></sst>",
        "xl/styles.xml":
          '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
        "xl/s.xml": `<worksheet>${sheet}</worksheet>`,
      }),
    );

    expect(text.split("\n").map((line) => line.split(/\s{3,}/))).toEqual([
      ["\vSample Meet", "May 3, 2019"],
      ["\vAnna Example", "12.5"],
    ]);
  });

  test("downloads a workbook link and unpacks it; a web page or a broken zip gives no text", async () => {
    const files: Record<string, Uint8Array> = {
      "/results.xlsx": workbook([{ rows: [["Sample Results 2019"]] }]),
      "/results-broken.xlsx": zip({ "other.txt": "x" }),
      "/results-blocked.xlsx": new TextEncoder().encode("<!DOCTYPE html>"),
    };
    const server = Bun.serve({
      port: 0,
      fetch: (request) => new Response(files[new URL(request.url).pathname]),
    });
    const dir = await mkdtemp(join(tmpdir(), "diveten-office-"));
    try {
      const read = async (path: string) => {
        const saved = join(dir, "file");
        await downloadPdf(`http://127.0.0.1:${server.port}${path}`, saved, true);
        return extractResultsText(saved, 1000, path);
      };

      expect(await read("/results.xlsx")).toBe("\vSample Results 2019");
      expect(await read("/results-broken.xlsx")).toBe("");
      await expect(read("/results-blocked.xlsx")).rejects.toThrow("first bytes");
    } finally {
      server.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("reads name titles one space apart as one column in a sheet's cells", () => {
    const booklet = parseBooklet(
      officeText(
        workbook([
          {
            rows: [
              ["Sample Invitational 2019"],
              ["Girls C 3m"],
              ["Place", "First Name Last Name", "Club", "Score"],
              [1, "Anna Example", "Kelowna Divers", 101.5],
              [2, "EXAMPLE BEA", "WRD", 91.5],
            ],
          },
        ]),
      ),
    );

    expect(booklet.problems).toEqual([]);
    expect(booklet.events[0].entries.map((e) => [e.divers[0], e.club, e.total])).toEqual([
      ["Anna Example", "Kelowna Divers", 101.5],
      ["EXAMPLE BEA", "WRD", 91.5],
    ]);
  });

  test("stores no split name under a one-cell title of a sheet with no club column", () => {
    const booklet = parseBooklet(
      officeText(
        workbook([
          {
            rows: [
              ["Sample Invitational 2019"],
              ["Girls C 3m"],
              ["Place", "Last Name First Name", "", "Score"],
              [1, "Van Example", "Anna", 101.5],
            ],
          },
        ]),
      ),
    );

    expect(booklet.events).toEqual([]);
    expect(booklet.problems.map((p) => p.reason)).toEqual(["name columns unclear"]);
  });

  test("heads no sheet's rows by another sheet's division or heading", () => {
    const booklet = parseBooklet(
      officeText(
        workbook([
          {
            rows: [
              ["Sample Invitational 2019"],
              ["Novice"],
              ["Girls A 3m"],
              [1, "Anna Example", "WRD", 101.5],
            ],
          },
          { rows: [["Girls A 3m"], [1, "Bea Sample", "WRD", 201.5]] },
          { rows: [[1, "Cleo Invented", "WRD", 91.5]] },
          {
            rows: [
              ["Filles", "11 ans et moins", "1m"],
              [1, "Dana Madeup", "WRD", 81.5],
            ],
          },
        ]),
      ),
    );

    expect(booklet.events.map((e) => [e.ageGroup, e.entries.map((row) => row.club)])).toEqual([
      ["A Novice", ["WRD"]],
      ["A", ["WRD"]],
      ["11 ans et moins", ["WRD"]],
    ]);
    expect(booklet.problems.map((p) => p.reason)).toEqual(["event heading names no sex"]);
  });

  test("reads a document's table rows as lines of cells", () => {
    const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const text = officeText(
      zip({
        "word/document.xml": `<w:document><w:body>${paragraph("Sample Memorial 2015")}${paragraph(
          "Girls F - 1 metre",
        )}<w:tbl><w:tr>${cell("1")}${cell("Anna Example")}${cell("FVD")}${cell(
          "101.25",
        )}</w:tr></w:tbl></w:body></w:document>`,
      }),
    );

    expect(text).toBe("Sample Memorial 2015\nGirls F - 1 metre\n\v1   Anna Example   FVD   101.25");
  });

  test("discovers a workbook only when its link names results", async () => {
    const links = await extractPdfLinksFromHtml(
      `<a href="/s/Tableau-des-resultats-2026.xlsx">Régionale</a>
       <a href="/s/Re%CC%81sultats.xlsx">Régionale</a>
       <a href="/s/Feuille.docx">Résultats</a>
       <a href="/s/R%E9gionale.xlsx">Résultats</a>
       <a href="/s/FORM-TEST.xlsx">Formulaire d’inscription</a>`,
      "https://www.plongeon.qc.ca/saison",
    );

    expect(links.map((link) => new URL(link.url).pathname)).toEqual([
      "/s/Tableau-des-resultats-2026.xlsx",
      "/s/Re%CC%81sultats.xlsx",
      "/s/Feuille.docx",
      "/s/R%E9gionale.xlsx",
    ]);
  });
});
