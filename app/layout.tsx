import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'JECRC Feud',
  description: "Family Feud style survey game for the JECRC fresher's party.",
};

export const viewport: Viewport = {
  themeColor: '#030b22',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
