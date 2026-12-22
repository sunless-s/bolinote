import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BoliNote — Meeting notes",
  description:
    "Record or upload a meeting in Nepali, Nepanglish or English. Get a cleaned transcript, clear action items and minutes in the language you choose.",
  applicationName: "BoliNote",
};

export const viewport: Viewport = {
  themeColor: "#f4f1e9",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-dvh font-sans antialiased">{children}</body>
    </html>
  );
}