/** Frame of the pages before the app: log in, register and the first setup. */
import type { ReactNode } from "react";
import { useNoOfflineMode } from "../offline/mode";
import { Logo } from "../ui/Logo";
import { StatusBarInset } from "../ui/StatusBarInset";
import { ChosenServer, StepMark } from "./ServerStep";

interface Props {
  title: string;
  subtitle?: string;
  /** Follows on the address of the server when an app starts. */
  afterServer?: boolean;
  children: ReactNode;
}

export function AuthLayout({ title, subtitle, afterServer = false, children }: Props) {
  useNoOfflineMode();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-linear-to-b from-hero to-canvas to-75% px-6 py-10">
      <div className="fixed inset-x-0 top-0">
        <StatusBarInset />
      </div>
      <div className="w-full max-w-sm">
        <div className="mb-10 flex items-center gap-2.5">
          <Logo className="h-11 w-11 text-accent" />
          <span className="text-2xl font-semibold tracking-tight">betterspotify</span>
        </div>
        {afterServer && <StepMark />}
        <h1 className="text-2xl!">{title}</h1>
        {subtitle !== undefined && <p className="mt-1.5 text-text/75">{subtitle}</p>}
        {afterServer && <ChosenServer />}
        {children}
      </div>
    </main>
  );
}
