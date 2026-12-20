import type { RouteObject } from "react-router";
import { AuthGate } from "./auth/AuthGate";
import { LoginPage } from "./auth/LoginPage";
import { SetupPage } from "./auth/SetupPage";
import { Placeholder } from "./pages/Placeholder";

export const routes: RouteObject[] = [
  { path: "/setup", element: <SetupPage /> },
  { path: "/login", element: <LoginPage /> },
  {
    element: <AuthGate />,
    children: [
      { index: true, element: <Placeholder /> },
      { path: "*", element: <Placeholder /> },
    ],
  },
];