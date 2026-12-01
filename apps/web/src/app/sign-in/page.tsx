import { SignIn } from './SignIn';

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ again?: string }> }) {
  return <SignIn again={Boolean((await searchParams).again)} />;
}
