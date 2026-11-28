"use client";

import Link from "next/link";
import { FileText, LayoutDashboard, Upload } from "lucide-react";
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
                {toReview > 0 && <SidebarMenuBadge className="text-amber-700">{toReview}</SidebarMenuBadge>}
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
                        {pending > 0 && <SidebarMenuBadge className="text-amber-700">{pending}</SidebarMenuBadge>}
                      </SidebarMenuItem>
                    );
                  })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          {toReview > 0 ? `${toReview} values waiting for review` : "Nothing waiting for review"}
        </p>
      </SidebarFooter>
    </Sidebar>
  );
}
