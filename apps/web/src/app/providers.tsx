"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { ThemeProvider } from "next-themes";
import { useEffect, useState, type ReactNode } from "react";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import { ThemeToggle } from "@/theme-toggle";
import { AppSidebar } from "@/AppSidebar";
import { useDocuments } from "@/documents";
import { useRoute } from "@/route";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1 } } }));
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <Gate>{children}</Gate>
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

/** Public pages render bare; everything else needs a session and gets the app shell. */
function Gate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const session = authClient.useSession();
  const isPublic = pathname === "/sign-in";
  const signedOut = !session.isPending && !session.data;

  useEffect(() => {
    if (!isPublic && signedOut) router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`);
  }, [isPublic, signedOut, pathname, router]);

  if (isPublic) return <>{children}</>;
  if (session.isPending || signedOut) {
    return (
      <div className="flex min-h-svh items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }
  return <Shell>{children}</Shell>;
}

function Shell({ children }: { children: ReactNode }) {
  const route = useRoute();
  const documents = useDocuments();
  const current = route.page === "document" ? documents.data?.documents.find((doc) => doc.id === route.id) : undefined;
  return (
    <SidebarProvider>
      <AppSidebar route={route} />
      <SidebarInset>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 h-4" />
          <span className="truncate text-sm font-medium">{route.page === "overview" ? "Overview" : (current?.title ?? "Document")}</span>
          <ThemeToggle className="ml-auto" />
        </header>
        <div className="flex-1 p-4 md:p-6">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
