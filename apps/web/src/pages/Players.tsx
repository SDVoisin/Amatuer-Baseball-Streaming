import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { type PlayerT, api } from "../api";
import { height } from "../format";

export function PlayersPage() {
  const [search, setSearch] = useState("");
  const q = useQuery({ queryKey: ["players"], queryFn: () => api<{ players: PlayerT[] }>("/api/players") });
  const s = search.trim().toLowerCase();
  const list = (q.data?.players ?? []).filter((p) => !s || `${p.firstName} ${p.lastName}`.toLowerCase().includes(s));
  return (
    <main className="page">
      <div className="page-head">
        <h1>Players</h1>
        <div className="actions">
          <input type="search" placeholder="Find a player" aria-label="Find a player" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      {q.isLoading && <p className="muted">Loading players…</p>}
      {q.data && !list.length && <div className="empty">{search ? "No players match that name." : "No players you can see yet."}</div>}
      {list.length > 0 && (
        <div className="table-scroll">
          <table className="stats">
            <thead>
              <tr>
                <th>Player</th>
                <th>Pos</th>
                <th>B/T</th>
                <th>Class</th>
                <th>Ht</th>
                <th>Wt</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/players/${p.id}`}>
                      {p.lastName}, {p.firstName}
                    </Link>
                  </td>
                  <td>{p.primaryPosition ?? "–"}</td>
                  <td>
                    {p.bats ?? "?"}/{p.throws ?? "?"}
                  </td>
                  <td>{p.gradYear ?? "–"}</td>
                  <td>{height(p.heightIn) ?? "–"}</td>
                  <td>{p.weightLb ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
