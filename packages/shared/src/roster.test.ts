import { describe, expect, it } from "vitest";
import { parseRosterText } from "./roster.js";

describe("pasted rosters", () => {
  it("reads the common layouts", () => {
    const { rows, skipped } = parseRosterText(
      [
        "No\tName\tPos\tB/T\tClass",
        "12\tHolden Dietrich\tCF\tR/R\t2027",
        "#3, Tunks, Hayden, SS, L/R, Class of 2026",
        "45  Carter O'Connor  LHP  '27",
        "0 Omar Sulaiman DH L/L",
        "",
        "Ben Ewing",
        "----",
      ].join("\n"),
    );
    expect(rows).toEqual([
      { jerseyNumber: "12", firstName: "Holden", lastName: "Dietrich", primaryPosition: "CF", bats: "R", throws: "R", gradYear: 2027 },
      { jerseyNumber: "3", firstName: "Hayden", lastName: "Tunks", primaryPosition: "SS", bats: "L", throws: "R", gradYear: 2026 },
      { jerseyNumber: "45", firstName: "Carter", lastName: "O'Connor", primaryPosition: "P", bats: null, throws: "L", gradYear: 2027 },
      { jerseyNumber: "0", firstName: "Omar", lastName: "Sulaiman", primaryPosition: "DH", bats: "L", throws: "L", gradYear: null },
      { jerseyNumber: null, firstName: "Ben", lastName: "Ewing", primaryPosition: null, bats: null, throws: null, gradYear: null },
    ]);
    expect(skipped).toEqual([{ line: 8, text: "----" }]);
  });

  it("keeps multi-word first names and a lone name", () => {
    const { rows } = parseRosterText("7 Mary Kate Smith 1B\n22 Tiago");
    expect(rows[0]).toMatchObject({ firstName: "Mary Kate", lastName: "Smith", primaryPosition: "1B" });
    expect(rows[1]).toMatchObject({ firstName: "Tiago", lastName: "#22" });
  });
});

describe("spreadsheet rosters", () => {
  it("reads a header row with team, measurements, hometown and school", async () => {
    const { parseRosterSheet, parseHeight } = await import("./roster.js");
    const text = ["Team\t#\tPlayer\tPos\tHT\tWT\tBats\tThrows\tHometown\tGrad Year\tHigh School", "18U Roster\t2\tAshton Gaulton\tINF\t6ft2\t165\tL\tR\tMooretown, ON\t2025/26\tSt Patricks", "17U Roster\t3\tMason Vandenberg\tINF/RHP\t6ft4\t220.0\tR\tR\tStrathroy\t2026/27\tHoly Cross", "13U\tOO\tTalan Ward\t\t\t\tL\tL\tSt. Marys, ON\t\t"].join("\n");
    const r = parseRosterSheet(text)!;
    expect(r.rows).toHaveLength(3);
    expect(r.rows[0]).toMatchObject({ team: "18U Roster", jerseyNumber: "2", firstName: "Ashton", lastName: "Gaulton", heightIn: 74, weightLb: 165, bats: "L", throws: "R", gradYear: 2025, hometown: "Mooretown, ON", school: "St Patricks" });
    expect(r.rows[1]).toMatchObject({ positions: ["INF", "RHP"], primaryPosition: "SS", weightLb: 220 });
    expect(r.rows[2]).toMatchObject({ jerseyNumber: "OO", heightIn: null });
    expect(parseRosterSheet("12 Holden Dietrich CF")).toBeNull();
    expect(parseHeight("5,10")).toBe(70);
    expect(parseHeight("5 foot 11")).toBe(71);
    expect(parseHeight("6 foot")).toBe(72);
  });
});

describe("pasted spreadsheets", () => {
  it("reads quoted CSV fields", async () => {
    const { splitDelimited, parseRosterSheet } = await import("./roster.js");
    expect(splitDelimited('Player,Hometown\n"Ashton Gaulton","Mooretown, ON"\nMed,"16\'10"""')).toEqual([["Player", "Hometown"], ["Ashton Gaulton", "Mooretown, ON"], ["Med", "16'10\""]]);
    expect(parseRosterSheet('Team,Player,Hometown\n18U,Ashton Gaulton,"Mooretown, ON"')!.rows[0]!.hometown).toBe("Mooretown, ON");
  });
});
