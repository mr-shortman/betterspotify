import type { RouteObject } from "react-router";
import { Navigate, Outlet } from "react-router";
import { AuthGate } from "./auth/AuthGate";
import { LoginPage } from "./auth/LoginPage";
import { RegisterPage } from "./auth/RegisterPage";
import { SetupPage } from "./auth/SetupPage";
import { useMe } from "./auth/useMe";
import { AdminPage } from "./admin/AdminPage";
import { AlbumPage } from "./albums/AlbumPage";
import { ArtistPage } from "./artists/ArtistPage";
import { AppLayout } from "./layout/AppLayout";
import { CdPage } from "./cd/CdPage";
import { ArchivePage } from "./import/ArchivePage";
import { ImportPage } from "./import/ImportPage";
import { SpotifyReviewPage } from "./import/SpotifyReviewPage";
import { QualityPage } from "./import/QualityPage";
import { UploadPage } from "./import/UploadPage";
import { LibraryPage } from "./library/LibraryPage";
import { HomePage } from "./home/HomePage";
import { ComingSoon } from "./pages/ComingSoon";
import { GuestPage } from "./party/GuestPage";
import { PlaylistPage } from "./playlists/PlaylistPage";
import { RadioPage } from "./radio/RadioPage";
import { SearchPage } from "./search/SearchPage";
import { SharePage } from "./share/SharePage";
import { SettingsPage } from "./settings/SettingsPage";
import { SimilarPage } from "./tracks/SimilarPage";
import { YtMusicAlbumPage } from "./ytmusic/YtMusicAlbumPage";
import { YtMusicArtistPage } from "./ytmusic/YtMusicArtistPage";

function AdminGuard() {
  const me = useMe();
  if (me.data?.role !== "admin") return <Navigate to="/" replace />;
  return <Outlet />;
}

export const routes: RouteObject[] = [
  { path: "/setup", element: <SetupPage /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  { path: "/party/:link", element: <GuestPage /> },
  {
    element: <AuthGate />,
    children: [
      { path: "share", element: <SharePage /> },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <HomePage /> },
          { path: "search", element: <SearchPage /> },
          { path: "library/:tab?", element: <LibraryPage /> },
          { path: "playlists/:id", element: <PlaylistPage /> },
          { path: "artists/:id", element: <ArtistPage /> },
          { path: "albums/:id", element: <AlbumPage /> },
          { path: "radio/:id?", element: <RadioPage /> },
          { path: "tracks/:id/similar", element: <SimilarPage /> },
          { path: "ytmusic/albums/:id", element: <YtMusicAlbumPage /> },
          { path: "ytmusic/artists/:id", element: <YtMusicArtistPage /> },
          { path: "import", element: <ImportPage /> },
          { path: "import/archive", element: <ArchivePage /> },
          { path: "import/quality", element: <QualityPage /> },
          { path: "import/files", element: <UploadPage /> },
          { path: "import/cd", element: <CdPage /> },
          { path: "import/spotify/:id", element: <SpotifyReviewPage /> },
          { path: "settings/:section?", element: <SettingsPage /> },
          {
            element: <AdminGuard />,
            children: [{ path: "admin", element: <AdminPage /> }],
          },
          { path: "*", element: <ComingSoon /> },
        ],
      },
    ],
  },
];
