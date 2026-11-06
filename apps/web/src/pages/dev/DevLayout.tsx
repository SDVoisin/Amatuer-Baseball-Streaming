/**
 * Development: the organization overview, testing events, strength and TrackMan sessions.
 * Staff only.
 */
import { NavLink, Navigate, Route, Routes } from "react-router";
import { useSession } from "../../session";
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
        <NavLink to="/dev/strength">Strength</NavLink>
        <NavLink to="/dev/trackman">TrackMan</NavLink>
      </nav>
      <Routes>
        <Route index element={<DevOverview />} />
        <Route path="testing" element={<TestingPage />} />
        <Route path="testing/:id" element={<TestEventPage />} />
        <Route path="strength" element={<StrengthPage />} />
        <Route path="trackman" element={<TrackmanPage />} />
        <Route path="trackman/new" element={<TmSessionForm />} />
        <Route path="trackman/:id" element={<TmSessionPage />} />
      </Routes>
    </main>
  );
}
