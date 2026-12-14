import type { Metadata } from "next";
import Link from "next/link";
import { ThemeToggle } from "./components/ThemeToggle";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://sabalanerp.com"),
  title: "استعلام قیمت سبلان",
  description: "سامانه استعلام قیمت محصولات سنگ سبلان",
  icons: {
    icon: "/brand/sabalan-logo.jpg",
    shortcut: "/brand/sabalan-logo.jpg",
    apple: "/brand/sabalan-logo.jpg",
  },
  openGraph: {
    title: "استعلام قیمت سبلان",
    description: "سامانه استعلام قیمت محصولات سنگ سبلان",
    images: ["/brand/sabalan-logo.jpg"],
  },
  twitter: {
    card: "summary",
    title: "استعلام قیمت سبلان",
    description: "سامانه استعلام قیمت محصولات سنگ سبلان",
    images: ["/brand/sabalan-logo.jpg"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fa" dir="rtl" suppressHydrationWarning>
      <body>
        <div className="inquiry-banner">
          <div className="inquiry-banner-inner">
            <Link href="/" className="inquiry-brand">
              <img src="/brand/sabalan-logo.jpg" width="36" height="36" alt="" />
              <span>استعلام قیمت سبلان</span>
            </Link>
            <ThemeToggle />
          </div>
        </div>
        {children}
      </body>
    </html>
  );
}
