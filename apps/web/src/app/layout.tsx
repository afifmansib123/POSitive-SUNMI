import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { session } from '@/lib/session';
import { Words } from '@/ui/Words';
import './globals.css';

export const metadata: Metadata = { title: 'POSitive back office' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// Every page gets the person's language; the pages of the back office itself add what the
// person may do and how the shop writes its numbers ((office)/layout.tsx).
export default async function RootLayout({ children }: { children: ReactNode }) {
  const { lang } = await session();
  return (
    <html lang={lang}>
      <body>
        <Words lang={lang}>{children}</Words>
      </body>
    </html>
  );
}
