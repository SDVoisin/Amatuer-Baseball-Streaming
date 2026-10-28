/**
 * Where did everyone end up? Shows the batter and each runner with a destination picker,
 * pre-filled with standard-scoring defaults that the scorer can change.
 */
import type { BaseFrom, BaseTo, RunnerMove } from "@diamond/shared";

const DEST_LABEL: Record<string, string> = { "1": "First", "2": "Second", "3": "Third", H: "Scored", out: "Out", stay: "Stays" };

export function RunnerEditor({
  bases,
  batterName,
  includeBatter,
  moves,
  onChange,
  names,
}: {
  bases: { 1: string | null; 2: string | null; 3: string | null };
  batterName?: string;
  includeBatter: boolean;
  moves: RunnerMove[];
  onChange: (m: RunnerMove[]) => void;
  names: Record<string, { name: string }>;
}) {
  const rows: { from: BaseFrom; who: string }[] = [];
  if (includeBatter) rows.push({ from: "B", who: batterName ?? "Batter" });
  for (const b of [3, 2, 1] as const) {
    const id = bases[b];
    if (id) rows.push({ from: b, who: `${names[id]?.name ?? "Runner"} (on ${DEST_LABEL[String(b)]!.toLowerCase()})` });
  }
  if (!rows.length) return <p className="muted" style={{ margin: 0 }}>Nobody on base.</p>;

  const set = (from: BaseFrom, value: string) => {
    const rest = moves.filter((m) => m.from !== from);
    if (value === "stay") return onChange(rest);
    const to: BaseTo = value === "H" || value === "out" ? value : (Number(value) as 1 | 2 | 3);
    onChange([...rest, { from, to }]);
  };
  const options = (from: BaseFrom) => {
    const start = from === "B" ? 0 : from;
    const list: string[] = from === "B" ? [] : ["stay"];
    for (let b = start + 1; b <= 3; b++) list.push(String(b));
    list.push("H", "out");
    return list;
  };
  return (
    <table className="runner-table">
      <tbody>
        {rows.map((r) => {
          const m = moves.find((x) => x.from === r.from);
          const value = m ? String(m.to) : r.from === "B" ? "" : "stay";
          return (
            <tr key={String(r.from)}>
              <td>{r.who}</td>
              <td style={{ width: 130 }}>
                <select aria-label={`Where ${r.who} ended up`} value={value} onChange={(e) => set(r.from, e.target.value)}>
                  {r.from === "B" && !m && <option value="">Choose…</option>}
                  {options(r.from).map((o) => (
                    <option key={o} value={o}>
                      {DEST_LABEL[o]}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
