import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";

/**
 * The record a link asked this page to open (`?id=`). The parameter is taken off the address bar once read, so
 * following the same notification again opens the record again, and a reload does not reopen a closed one.
 * Call `clear` when the record has been opened (or found to be gone).
 */
export function useDeepLinkId(): [string | null, () => void] {
  const search = useSearch();
  const [location, navigate] = useLocation();
  const id = new URLSearchParams(search).get("id");
  const [pending, setPending] = useState<string | null>(id);
  useEffect(() => {
    if (!id) return;
    setPending(id);
    navigate(location, { replace: true });
  }, [id, location, navigate]);
  return [pending ?? id, () => setPending(null)];
}
