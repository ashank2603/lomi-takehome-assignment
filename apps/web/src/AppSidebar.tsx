"use client";

import Link from "next/link";
import { ChevronsUpDown, FileText, LayoutDashboard, LogOut, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
} from "@/components/ui/sidebar";
import { useDocuments } from "./documents";
import { UploadDocumentDialog } from "./dialogs";
import { href, type Route } from "./route";
import { DocumentStateIcon } from "./status";

export function AppSidebar({ route }: { route: Route }) {
  const documents = useDocuments();
  const docs = documents.data?.documents ?? [];
  const toReview = docs.reduce((sum, doc) => sum + (doc.status === "extracted" ? doc.progress.pending : 0), 0);
  const groups = [...new Set(docs.map((doc) => doc.type))].sort();

  return (
    <Sidebar>
      <SidebarHeader className="gap-3">
        <Link href="/" className="flex items-center gap-2 px-1 pt-1">
          <div className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <FileText className="size-4" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold">Lomi</div>
            <div className="text-xs text-muted-foreground">Document review</div>
          </div>
        </Link>
        <UploadDocumentDialog
          trigger={
            <Button className="w-full">
              <Upload data-icon="inline-start" /> Upload document
            </Button>
          }
        />
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton isActive={route.page === "overview"} render={<Link href={href({ page: "overview" })} />}>
                  <LayoutDashboard />
                  <span>Overview</span>
                </SidebarMenuButton>
                {toReview > 0 && <SidebarMenuBadge className="text-amber-700 dark:text-amber-400">{toReview}</SidebarMenuBadge>}
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {documents.isLoading && (
          <SidebarGroup>
            <SidebarMenu>
              {[0, 1, 2].map((key) => (
                <SidebarMenuItem key={key}>
                  <SidebarMenuSkeleton showIcon />
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}

        {groups.map((type) => (
          <SidebarGroup key={type}>
            <SidebarGroupLabel className="capitalize">{type.replace(/_/g, " ")}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {docs
                  .filter((doc) => doc.type === type)
                  .map((doc) => {
                    const pending = doc.status === "extracted" ? doc.progress.pending : 0;
                    return (
                      <SidebarMenuItem key={doc.id}>
                        <SidebarMenuButton
                          isActive={route.page === "document" && route.id === doc.id}
                          render={<Link href={href({ page: "document", id: doc.id })} title={doc.title} />}
                        >
                          <DocumentStateIcon status={doc.status} pending={pending} />
                          <span>{doc.title}</span>
                        </SidebarMenuButton>
                        {pending > 0 && <SidebarMenuBadge className="text-amber-700 dark:text-amber-400">{pending}</SidebarMenuBadge>}
                      </SidebarMenuItem>
                    );
                  })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <p className="px-2 text-xs text-muted-foreground">
          {toReview > 0 ? `${toReview} values waiting for review` : "Nothing waiting for review"}
        </p>
        <UserMenu />
      </SidebarFooter>
    </Sidebar>
  );
}

function UserMenu() {
  const router = useRouter();
  const session = authClient.useSession();
  const user = session.data?.user;
  if (!user) return null;
  const initials = user.name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger render={<SidebarMenuButton size="lg" />}>
            <div className="flex size-8 items-center justify-center rounded-lg bg-sidebar-primary text-xs font-semibold text-sidebar-primary-foreground">
              {initials}
            </div>
            <div className="grid flex-1 text-left leading-tight">
              <span className="truncate text-sm font-medium">{user.name}</span>
              <span className="truncate text-xs text-muted-foreground">{user.email}</span>
            </div>
            <ChevronsUpDown className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="min-w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Signed in as {user.email}</DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                void authClient.signOut().then(() => router.replace("/sign-in"));
              }}
            >
              <LogOut /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
