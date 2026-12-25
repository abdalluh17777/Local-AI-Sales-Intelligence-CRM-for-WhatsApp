import { BrandMark } from "@/components/BrandMark";
import { ar } from "@/lib/i18n/ar";

/** Shown while the first route loaders run (auth check). */
export function SplashScreen() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-bg" aria-busy>
      <BrandMark className="size-12 animate-pulse motion-reduce:animate-none" />
      <p className="text-sm text-muted-foreground" role="status">
        {ar.app.loading}
      </p>
    </div>
  );
}
