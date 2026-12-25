import { CircleCheck, Download, MonitorSmartphone } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ar } from "@/lib/i18n/ar";
import { promptInstall, usePwa } from "@/lib/pwa";

/** الإعدادات › عام: «تثبيت التطبيق» (PWA). Enabled when the browser offers the install prompt. */
export function InstallAppCard() {
  const pwa = usePwa();
  const install = () => {
    void promptInstall().then((outcome) => {
      if (outcome === "accepted") toast.success(ar.pwa.accepted);
      else if (outcome === "dismissed") toast(ar.pwa.dismissed);
    });
  };
  const status = pwa.standalone ? ar.pwa.standalone : pwa.installed ? ar.pwa.installed : pwa.canInstall ? null : ar.pwa.unavailable;
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-4" aria-labelledby="pwa-title" data-testid="install-card">
      <div className="flex items-start gap-2">
        <MonitorSmartphone className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0">
          <h2 id="pwa-title" className="text-title font-semibold">
            {ar.pwa.title}
          </h2>
          <p className="text-sm text-muted-foreground">{ar.pwa.description}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {pwa.installed || pwa.standalone ? (
          <span className="inline-flex items-center gap-1.5 text-sm text-ok" data-testid="install-status">
            <CircleCheck className="size-4" aria-hidden />
            {status}
          </span>
        ) : (
          <>
            <Button onClick={install} disabled={!pwa.canInstall} data-testid="install-app">
              <Download aria-hidden />
              {ar.pwa.install}
            </Button>
            {status ? (
              <span className="text-meta text-muted-foreground" data-testid="install-status">
                {status}
              </span>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
