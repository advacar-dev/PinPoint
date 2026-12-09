"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

/**
 * Writes a print page's choices to its address. A choice that changes which
 * records print reloads them through the router; any other choice only
 * replaces the address. A reload that lands after a later choice puts back
 * its own, older address, so once the reload is done the latest address is
 * written again: a reload or a shared link then prints what the page showed.
 */
export function usePrintAddress(): {
  pending: boolean;
  writeAddress: (href: string, reload: boolean) => void;
} {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const latest = React.useRef<string | null>(null);

  React.useEffect(() => {
    const href = latest.current;
    if (pending || href === null) return;
    const shown = `${window.location.pathname}${window.location.search}`;
    if (shown !== href) window.history.replaceState(null, "", href);
  }, [pending]);

  const writeAddress = (href: string, reload: boolean): void => {
    latest.current = href;
    if (reload) {
      startTransition(() => router.replace(href, { scroll: false }));
    } else {
      window.history.replaceState(null, "", href);
    }
  };

  return { pending, writeAddress };
}
