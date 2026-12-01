import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="narrow">
      <p className="notice bad" data-testid="not-found">404</p>
      <Link href="/products">POSitive</Link>
    </main>
  );
}
