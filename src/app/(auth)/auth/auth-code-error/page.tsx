import type { ReactElement } from "react";
import Link from "next/link";
import { Button } from "~/components/ui/button";

export default function AuthCodeErrorPage(): ReactElement {
  return (
    <section className="space-y-4 text-center">
      <h1 className="text-2xl font-semibold">Sign-in Error</h1>
      <p className="text-pretty text-sm text-muted-foreground">
        That link has expired, was already used, or was opened in a different
        browser from the one you started in.
      </p>
      <div className="flex flex-col gap-3 pt-2">
        <Button asChild>
          <Link href="/forgot-password">Email me a new link</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/login">Sign in</Link>
        </Button>
      </div>
    </section>
  );
}
