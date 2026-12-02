import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "axon v1 — Live Interactive Demo (Onyx)",
  description:
    "Live monitor and interactive demo for axon v1, the keeper + event bus realm on Gno.land Onyx testnet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
