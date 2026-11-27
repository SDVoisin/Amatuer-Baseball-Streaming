import { AlumniPage } from "./pages/Alumni";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes } from "react-router";
import { ApiError } from "./api";
import { AppHeader } from "./components/AppShell";
import { ClipsPage } from "./pages/Clips";
import { ComparePage } from "./pages/Compare";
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
  const { me, loading } = useSession();
  if (loading) return <div className="boot" aria-label="Loading" />;
  if (!me) return <Navigate to="/login" replace />;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <AppHeader />
      <div id="main" className="main-area">
        <Outlet />
      </div>
    </>
  );
}

function Home() {
  const { me } = useSession();
  // Players and parents land on their own profile; staff on development; anyone else on the schedule.
  // Players land on their workouts.
  if (me && me.user.role === "player" && me.playerIds[0]) return <Navigate to={`/players/${me.playerIds[0]}/workouts`} replace />;
  if (me && me.user.role === "parent" && me.playerIds[0]) {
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
              <Route path="/compare" element={<ComparePage />} />
              <Route path="/players" element={<PlayersPage />} />
              <Route path="/players/:id/*" element={<PlayerPage />} />
              <Route path="/playlists" element={<PlaylistsPage />} />
              <Route path="/playlists/:id" element={<PlaylistPage />} />
              <Route path="/fields" element={<FieldsPage />} />
              <Route path="/league" element={<LeaguePage />} />
              <Route path="/people" element={<PeoplePage />} />
              <Route path="/alumni" element={<AlumniPage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route
                path="*"
                element={
                  <main className="page not-found">
                    <h1>Page not found</h1>
                    <p className="muted">That page doesn't exist or has moved.</p>
                    <Link className="btn primary" to="/">
                      Go to the home page
                    </Link>
                  </main>
                }
              />
            </Route>
          </Routes>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
