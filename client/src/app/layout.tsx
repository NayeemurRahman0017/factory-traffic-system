import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "react-hot-toast";

export const metadata: Metadata = {
  title: "Factory Floor Traffic & Bay Interlock — Operator Console",
  description: "Live intersection control, telemetry simulation and audit history for Junction A–D.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-hmi-bg text-hmi-text">
        {children}
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: "#1c2330",
              color: "#e6edf3",
              border: "1px solid #2d3646",
              fontFamily: "inherit",
            },
            success: { iconTheme: { primary: "#2ea043", secondary: "#e6edf3" } },
            error: { iconTheme: { primary: "#f85149", secondary: "#e6edf3" } },
          }}
        />
      </body>
    </html>
  );
}
