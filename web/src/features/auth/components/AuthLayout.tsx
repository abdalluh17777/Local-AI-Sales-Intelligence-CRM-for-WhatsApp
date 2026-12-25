import type { ReactNode } from "react";

import { BrandMark } from "@/components/BrandMark";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ar } from "@/lib/i18n/ar";

/** Centered card for /login and /setup, with the product name and a theme switch. */
export function AuthLayout({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-bg px-4 py-10">
      <title>{`${title} · ${ar.app.name}`}</title>
      <div className="absolute end-4 top-4">
        <ThemeToggle />
      </div>
      <main className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <BrandMark className="size-12" />
          <p dir="ltr" className="text-title font-semibold text-balance">
            {ar.app.fullName}
          </p>
          <p className="text-sm text-muted-foreground">{ar.app.tagline}</p>
        </div>
        <section aria-labelledby="auth-title" className="rounded-xl border bg-card p-6">
          <h1 id="auth-title" className="text-section font-semibold">
            {title}
          </h1>
          <p className="mt-1 mb-6 text-sm text-muted-foreground">{subtitle}</p>
          {children}
        </section>
      </main>
    </div>
  );
}
