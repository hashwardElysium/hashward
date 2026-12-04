import type { Metadata, Viewport } from "next";
import { Inter, Space_Grotesk } from "next/font/google";
import Providers from "@/components/Providers";
import { Footer, TopBar } from "@/components/Chrome";
import { cfg } from "@/lib/config";
import "./globals.css";

const body = Inter({ variable: "--font-body", subsets: ["latin"] });
const display = Space_Grotesk({ variable: "--font-display", subsets: ["latin"], weight: ["500", "600", "700"] });

const description = `${cfg.brand} is a token launchpad on ${cfg.chainName} where every token is signed by a one-time hash-based key (WOTS+), verified on-chain.`;

export const metadata: Metadata = {
  metadataBase: new URL(cfg.siteUrl || "http://localhost:3220"),
  title: { default: `${cfg.brand} | Post-quantum token launchpad on ${cfg.chainName}`, template: `%s | ${cfg.brand}` },
  description,
  openGraph: { title: `${cfg.brand} | Post-quantum token launchpad`, description },
};

export const viewport: Viewport = { themeColor: "#020908" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className={`${body.variable} ${display.variable}`}>
      <body>
        <Providers>
          <TopBar />
          {children}
          <Footer />
        </Providers>
      </body>
    </html>
  );
}
