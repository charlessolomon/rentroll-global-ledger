import { useState, type ReactNode } from "react";
import { AppSidebar } from "./AppSidebar";
import { AppTopbar } from "./AppTopbar";
import { Sheet, SheetContent } from "@/components/ui/sheet";

export function AppShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string | undefined;
  actions?: ReactNode | undefined;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="flex min-h-screen w-full bg-background">
      <AppSidebar className="hidden lg:flex" />

      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="w-[248px] border-0 bg-sidebar p-0">
          <AppSidebar className="w-full" onNavigate={() => setMenuOpen(false)} />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <AppTopbar title={title} subtitle={subtitle} onOpenMenu={() => setMenuOpen(true)} />
        {actions ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-b border-border bg-surface px-4 py-3 sm:px-6 lg:px-8">
            {actions}
          </div>
        ) : null}
        <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7">{children}</main>
      </div>
    </div>
  );
}
