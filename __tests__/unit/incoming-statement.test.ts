/** A PDF or Excel statement shared to Arth opens the reconciliation import (made-up names). */
import { hrefForIncoming, statementName } from "@/services/incoming-file";

describe("statementName", () => {
  it("keeps a statement's own name", () => {
    expect(statementName("/cache/Demo_Statement_Nov.pdf", "application/pdf")).toBe("Demo_Statement_Nov.pdf");
    expect(statementName("C:\\dl\\demo.XLSX")).toBe("demo.XLSX");
  });

  it("adds the extension when only the type says it is a statement", () => {
    expect(statementName("download", "application/pdf")).toBe("download.pdf");
    expect(statementName("sheet", "application/vnd.ms-excel")).toBe("sheet.xls");
  });

  it("says no to anything else", () => {
    expect(statementName("photo.jpg", "image/jpeg")).toBeNull();
    expect(statementName("backup.arth", "application/octet-stream")).toBeNull();
    expect(statementName("notes", null)).toBeNull();
  });
});

describe("hrefForIncoming", () => {
  it("opens the import screen with the shared file", () => {
    const href = hrefForIncoming({ kind: "statement", uri: "file:///cache/a b.pdf", name: "a b.pdf" });
    expect(href).toMatch(/^\/settings\/reconciliation\/new\?shared_uri=file%3A%2F%2F%2Fcache%2Fa%20b\.pdf&shared_name=a%20b\.pdf&at=\d+$/);
  });
});
