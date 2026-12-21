import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { publicEnv } from "@/lib/env";
import { HOME_TITLE, SITE_DESCRIPTION, SITE_NAME } from "@/lib/seo";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";
import { CheckinNudge } from "@/components/durability/CheckinNudge";
import { CaseNudge } from "@/components/stumpers/CaseNudge";
import { StaleDeploymentRecovery } from "@/components/StaleDeploymentRecovery";
import { SiteAnalytics } from "@/components/SiteAnalytics";

export const metadata: Metadata = {
  metadataBase: new URL(publicEnv.siteUrl),
  title: { default: HOME_TITLE, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  openGraph: { siteName: SITE_NAME, type: "website" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  themeColor: "#070D1C",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Reading request headers renders every page dynamically, so each response carries the
  // per-request CSP nonce from middleware (prerendered HTML can't have a fresh nonce).
  await headers();
  const readOnly = (await getSiteSettings().catch(() => null))?.read_only_mode ?? false;
  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col bg-bg text-fg">
        {/* Skip link lives in SiteHeader. */}
        {readOnly && (
          <div role="status" className="border-b border-warning/60 bg-warning/10 px-4 py-2 text-center font-mono text-xs text-warning">
            {PAUSED_MESSAGES.readOnly}
          </div>
        )}
        <SiteHeader />
        {!readOnly && <CheckinNudge />}
        {!readOnly && <CaseNudge />}
        <StaleDeploymentRecovery />
        <main id="main" className="flex-1">
          {children}
        </main>
        <SiteFooter />
        <SiteAnalytics />
      </body>
    </html>
  );
}
