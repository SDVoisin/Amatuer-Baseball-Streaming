/**
 * Development: the organization overview, testing events, training programs, strength, TrackMan sessions, plate
 * discipline and past seasons' GameChanger stats.
 * Staff only.
 */
import { NavLink, Navigate, Route, Routes } from "react-router";
import { useSession } from "../../session";
import { DisciplinePage } from "./Discipline";
import { PastStatsPage, StatSheetPage } from "./PastStats";
import { ProgramEditor, ProgramsPage } from "./Programs";
import { AnalysisPage, BiomechPage, ComparePage, NewAnalysisPage } from "./Biomech";
import { DevOverview } from "./Overview";
import { StrengthPage } from "./Strength";
import { TestEventPage, TestingPage } from "./Testing";
import { TmSessionForm, TmSessionPage, TrackmanPage } from "./Trackman";

export function DevelopmentPage() {
  const { can } = useSession();
  if (!can.coach) return <Navigate to="/" replace />;
  return (
    <main className="page">
      <div className="page-head" style={{ marginBottom: 8 }}>
        <h1>Development</h1>
      </div>
      <nav className="tabs" aria-label="Development sections">
        <NavLink end to="/dev">
          Overview
        </NavLink>
        <NavLink to="/dev/testing">Testing</NavLink>
        <NavLink to="/dev/program">Program</NavLink>
        <NavLink to="/dev/strength">Strength</NavLink>
        <NavLink to="/dev/biomech">Biomechanics</NavLink>
        <NavLink to="/dev/trackman">TrackMan</NavLink>
        <NavLink to="/dev/discipline">Plate discipline</NavLink>
        <NavLink to="/dev/stats">Past stats</NavLink>
      </nav>
      <Routes>
        <Route index element={<DevOverview />} />
        <Route path="testing" element={<TestingPage />} />
        <Route path="testing/:id" element={<TestEventPage />} />
        <Route path="program" element={<ProgramsPage />} />
        <Route path="program/:id" element={<ProgramEditor />} />
        <Route path="strength" element={<StrengthPage />} />
        <Route path="biomech" element={<BiomechPage />} />
        <Route path="biomech/new" element={<NewAnalysisPage />} />
        <Route path="biomech/compare" element={<ComparePage />} />
        <Route path="biomech/:id" element={<AnalysisPage />} />
        <Route path="trackman" element={<TrackmanPage />} />
        <Route path="trackman/new" element={<TmSessionForm />} />
        <Route path="trackman/:id" element={<TmSessionPage />} />
        <Route path="discipline" element={<DisciplinePage />} />
        <Route path="stats" element={<PastStatsPage />} />
        <Route path="stats/:id" element={<StatSheetPage />} />
      </Routes>
    </main>
  );
}
