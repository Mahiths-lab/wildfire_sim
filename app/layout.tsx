import type { Metadata } from "next";
import "./globals.css";
import "./barebones.css";
import "./themes.css";
import "./weather.css";
import "./forest-ml.css";
import "./pilot.css";
import "./reference-layout.css";

export const metadata: Metadata = {
  title: "Wildfire Sim",
  description: "Explore wind-driven wildfire spread in Davis, California with Open-Meteo modeled weather, moisture and WeatherAPI conditions and your uploaded historical wildfire dataset.",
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
