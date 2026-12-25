import { Construction } from "lucide-react";
import { useParams } from "react-router";

import { EmptyState } from "@/components/EmptyState";
import { placeholderFor } from "@/features/settings/tabs";
import NotFoundPage from "@/features/system/pages/NotFoundPage";
import { ar } from "@/lib/i18n/ar";

/** /settings/:section for sections that a later work package builds (matched after the specific routes). */
export default function SettingsPlaceholderPage() {
  const { section } = useParams();
  const key = placeholderFor(section);
  if (!key) return <NotFoundPage />;
  const p = ar.settings.placeholders[key];
  return (
    <section aria-label={p.title} className="flex flex-col gap-4">
      <title>{`${p.title} · ${ar.app.name}`}</title>
      <h2 className="text-section font-semibold">{p.title}</h2>
      <EmptyState icon={Construction} title={p.title} description={p.body} badge={ar.common.comingIn(p.phase)} />
    </section>
  );
}
