import type { ReactNode } from "react";

export const metadata = {
  title: "circle-ghl-sync",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, padding: "3rem 1.5rem", color: "#271512", background: "#FFF9F1" }}>
        {children}
      </body>
    </html>
  );
}
