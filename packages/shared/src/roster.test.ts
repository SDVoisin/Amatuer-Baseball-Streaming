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
