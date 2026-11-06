import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes, Link } from "react-router";
import { ApiError } from "./api";
import { BrandMark } from "./components/BrandMark";
import { ClipsPage } from "./pages/Clips";
import { FieldsPage } from "./pages/Fields";
import { OverlayPage } from "./pages/Overlay";
import { GamePage } from "./pages/Game";
import { LeaguePage } from "./pages/League";
import { AccountPage } from "./pages/Account";
import { PeoplePage } from "./pages/People";
import { WelcomePage } from "./pages/Welcome";
import { GamesPage } from "./pages/Games";
import { LoginPage } from "./pages/Login";
import { PlayerPage } from "./pages/Player";
import { PlayersPage } from "./pages/Players";
import { DevelopmentPage } from "./pages/dev/DevLayout";
import { PlaylistPage, PlaylistsPage } from "./pages/Playlists";
import { SharePage } from "./pages/Share";
import { SessionProvider, useSession } from "./session";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
      refetchOnWindowFocus: false,
    },
  },
});

function Shell() {
  const { me, loading, signOut, can } = useSession();
  if (loading) return null;
  if (!me) return <Navigate to="/login" replace />;
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Diamond Insights home">
          <BrandMark />
          Diamond Insights
        </Link>
        <nav aria-label="Main">
          {can.coach && <NavLink to="/dev">Development</NavLink>}
          <NavLink to="/games">Games</NavLink>
          {me.user.role !== "recruiter" && <NavLink to="/clips">Video search</NavLink>}
          <NavLink to="/players">Players</NavLink>
          <NavLink to="/playlists">Playlists</NavLink>
          {can.coach && <NavLink to="/league">League</NavLink>}
          {can.coach && <NavLink to="/fields">Fields</NavLink>}
          {can.admin && <NavLink to="/people">People</NavLink>}
        </nav>
        <div className="who">
          <Link to="/account" className="who-name" title="Your account">
            {me.user.name}
          </Link>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>
      <Outlet />
    </>
  );
}

function Home() {
  const { me } = useSession();
  // Players and parents land on their own profile; staff on development; anyone else on the schedule.
  if (me && (me.user.role === "player" || me.user.role === "parent") && me.playerIds[0]) {
    return <Navigate to={`/players/${me.playerIds[0]}`} replace />;
  }
  if (me && ["admin", "coach", "operator"].includes(me.user.role)) return <Navigate to="/dev" replace />;
  return <Navigate to="/games" replace />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <SessionProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/share/:token" element={<SharePage />} />
            <Route path="/welcome/:token" element={<WelcomePage />} />
            <Route path="/overlay/:id" element={<OverlayPage />} />
            <Route element={<Shell />}>
              <Route index element={<Home />} />
              <Route path="/dev/*" element={<DevelopmentPage />} />
              <Route path="/games" element={<GamesPage />} />
              <Route path="/games/:id/*" element={<GamePage />} />
              <Route path="/clips" element={<ClipsPage />} />
              <Route path="/players" element={<PlayersPage />} />
              <Route path="/players/:id/*" element={<PlayerPage />} />
              <Route path="/playlists" element={<PlaylistsPage />} />
              <Route path="/playlists/:id" element={<PlaylistPage />} />
              <Route path="/fields" element={<FieldsPage />} />
              <Route path="/league" element={<LeaguePage />} />
              <Route path="/people" element={<PeoplePage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="*" element={<div className="page"><h1>Page not found</h1><p><Link to="/">Go to the schedule</Link></p></div>} />
            </Route>
          </Routes>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
