import type { RouteObject } from "react-router";
import { Navigate, Outlet } from "react-router";
import { AuthGate } from "./auth/AuthGate";
import { LoginPage } from "./auth/LoginPage";
import { SetupPage } from "./auth/SetupPage";
import { useMe } from "./auth/useMe";
import { AppLayout } from "./layout/AppLayout";
import { ImportPage } from "./import/ImportPage";
import { LibraryPage } from "./library/LibraryPage";
import { ComingSoon } from "./pages/ComingSoon";
import { PlaylistPage } from "./playlists/PlaylistPage";

function AdminGuard() {
  const me = useMe();
  if (me.data?.role !== "admin") return <Navigate to="/" replace />;
  return <Outlet />;
}

export const routes: RouteObject[] = [
  { path: "/setup", element: <SetupPage /> },
  { path: "/login", element: <LoginPage /> },
  {
    element: <AuthGate />,
    children: [
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <ComingSoon /> },
          { path: "search", element: <ComingSoon /> },
          { path: "library/:tab?", element: <LibraryPage /> },
          { path: "playlists/:id", element: <PlaylistPage /> },
          { path: "import", element: <ImportPage /> },
          { path: "settings", element: <ComingSoon /> },
          {
            element: <AdminGuard />,
            children: [{ path: "admin", element: <ComingSoon /> }],
          },
          { path: "*", element: <ComingSoon /> },
        ],
      },
    ],
  },
];
