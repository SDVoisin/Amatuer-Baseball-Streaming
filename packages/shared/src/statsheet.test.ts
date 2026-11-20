import { describe, expect, it } from "vitest";
import { matchPlayer, parseStatSheet, splitPlayerName, statNumber } from "./statsheet.js";

describe("GameChanger stat sheets", () => {
  it("reads the CSV export with its group row, number and name columns, totals and glossary", () => {
    const csv = [
      ",,,Batting,,,,,,Pitching,,,",
      "Number,Last,First,GP,PA,AB,AVG,H,BB,IP,ERA,H,BB",
      '12,Smith,Jake,20,71,60,.317,19,9,12.1,2.27,10,4',
      '7,"Douglas",Roen,22,80,68,.294,20,10,,,,',
      "Totals,,,24,600,520,.271,141,62,140.0,3.10,120,55",
      "Glossary,,,,,,,,,,,,",
      "AVG,Batting average,,,,,,,,,,,",
    ].join("\n");
    const s = parseStatSheet(csv)!;
    expect(s.kind).toBe("mixed");
    expect(s.columns.map((c) => c.label)).toEqual(["GP", "PA", "AB", "AVG", "H", "BB", "IP", "ERA", "H", "BB"]);
    expect(s.columns[4]).toEqual({ label: "H", group: "Batting" });
    expect(s.columns[8]).toEqual({ label: "H", group: "Pitching" });
    expect(s.rows).toHaveLength(3);
    expect(s.rows[0]).toMatchObject({ name: "Jake Smith", first: "Jake", last: "Smith", jersey: "12", total: false });
    expect(s.rows[0]!.values[3]).toBe(".317");
    expect(s.rows[2]).toMatchObject({ name: "Team totals", total: true });
  });

  it("reads a table copied from the GameChanger web page", () => {
    const paste = ["Player\tGP\tPA\tAB\tAVG\tOBP", "Jake Smith #12\t20\t71\t60\t.317\t.410", "#7 Roen Douglas\t22\t80\t68\t.294\t.388", "Team\t\t\t\t\t", "Totals\t24\t600\t520\t.271\t.360"].join("\n");
    const s = parseStatSheet(paste)!;
    expect(s.kind).toBe("batting");
    expect(s.rows.map((r) => [r.name, r.jersey, r.total])).toEqual([
      ["Jake Smith", "12", false],
      ["Roen Douglas", "7", false],
      ["Team totals", null, true],
    ]);
  });

  it("knows a pitching sheet and rejects text that isn't a table", () => {
    expect(parseStatSheet("Name\tIP\tERA\tWHIP\nCole Lee\t20.2\t1.98\t1.05")!.kind).toBe("pitching");
    expect(parseStatSheet("hello\nworld")).toBeNull();
  });

  it("splits names and numbers", () => {
    expect(splitPlayerName("Smith, Jake")).toMatchObject({ name: "Jake Smith", first: "Jake", last: "Smith" });
    expect(splitPlayerName("J Smith (12)")).toMatchObject({ first: "J", last: "Smith", jersey: "12" });
    expect(statNumber(".317")).toBe(0.317);
    expect(statNumber("45.2%")).toBe(45.2);
    expect(statNumber("-")).toBeNull();
  });

  it("matches rows to players by name, initial, unique last name and jersey", () => {
    const players = [
      { id: "a", firstName: "Jake", lastName: "Smith", jerseyNumber: "12" },
      { id: "b", firstName: "Josh", lastName: "Smith", jerseyNumber: "4" },
      { id: "c", firstName: "Roen", lastName: "Douglas", jerseyNumber: "7" },
      { id: "d", firstName: "Zoé", lastName: "Tremblay", jerseyNumber: null },
    ];
    expect(matchPlayer({ name: "Jake Smith", first: "Jake", last: "Smith", jersey: null }, players)).toBe("a");
    expect(matchPlayer({ name: "J Smith", first: "J", last: "Smith", jersey: null }, players)).toBeNull(); // two J. Smiths
    expect(matchPlayer({ name: "J Smith", first: "J", last: "Smith", jersey: "4" }, players)).toBe("b");
    expect(matchPlayer({ name: "Douglas", first: null, last: "Douglas", jersey: null }, players)).toBe("c");
    expect(matchPlayer({ name: "Zoe Tremblay", first: "Zoe", last: "Tremblay", jersey: null }, players)).toBe("d");
    expect(matchPlayer({ name: "Nobody Here", first: "Nobody", last: "Here", jersey: null }, players)).toBeNull();
  });
});
