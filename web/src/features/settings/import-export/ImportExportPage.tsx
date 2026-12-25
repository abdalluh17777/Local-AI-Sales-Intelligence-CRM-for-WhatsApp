import { ExportsPanel } from "@/features/settings/import-export/ExportsPanel";
import { ti } from "@/features/settings/import-export/i18n";
import { ImportHistory } from "@/features/settings/import-export/ImportHistory";
import { ImportWizard } from "@/features/settings/import-export/ImportWizard";
import { useCrmLiveRefresh } from "@/features/shared-crm/live";
import { ar } from "@/lib/i18n/ar";

/** /settings/import-export: the six-step Excel import wizard, past imports and export downloads. */
export default function ImportExportPage() {
  // import.completed (also from the CLI) refreshes the history.
  useCrmLiveRefresh();
  return (
    <section aria-labelledby="import-export-title" className="flex flex-col gap-4">
      <title>{`${ti.title} · ${ar.app.name}`}</title>
      <div className="flex flex-col gap-1">
        <h2 id="import-export-title" className="text-section font-semibold">
          {ti.title}
        </h2>
        <p className="text-sm text-muted-foreground">{ti.description}</p>
      </div>
      <ImportWizard />
      <ImportHistory />
      <ExportsPanel />
    </section>
  );
}
