import type { Metadata } from "next";
import "./globals.css";
import "./barebones.css";
import "./themes.css";

export const metadata: Metadata = {
  title: "Ember — Wildfire Wind Simulator",
  description: "Explore wind-driven wildfire spread in Davis, California with WeatherAPI conditions and your uploaded historical wildfire dataset.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
