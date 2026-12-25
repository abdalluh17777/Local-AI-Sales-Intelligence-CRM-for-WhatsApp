import { NavLink, Outlet } from "react-router";

import { PageHeader } from "@/components/PageHeader";
import { SETTINGS_TABS } from "@/features/settings/tabs";
import { ar } from "@/lib/i18n/ar";
import { cn } from "@/lib/utils";

/** الإعدادات: sub-navigation at the start side, the section's forms at the end (DESIGN.md 4.12). */
export default function SettingsLayout() {
  return (
    <div className="mx-auto w-full max-w-[1200px]">
      <PageHeader title={ar.settings.title} description={ar.settings.description} />
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <nav aria-label={ar.settings.sectionsLabel} className="shrink-0 lg:sticky lg:top-20 lg:w-56">
          <ul className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:flex-col lg:overflow-visible">
            {SETTINGS_TABS.map((tab) => (
              <li key={tab.key} className="shrink-0">
                <NavLink
                  to={`/settings/${tab.path}`}
                  className={({ isActive }) =>
                    cn(
                      "flex h-9 items-center rounded-md px-3 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground",
                      isActive && "bg-brand-soft font-medium text-foreground",
                    )
                  }
                >
                  {tab.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 flex-1">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
