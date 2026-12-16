import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { clampPage, pageCount, pageRange, PAGE_SIZE } from "@/lib/paging";

interface PaginationProps {
  /** 1-based current page. */
  page: number;
  total: number;
  onPageChange: (page: number) => void;
  pageSize?: number;
  /** Plural noun for the footer text, for example "clients". */
  noun?: string;
  /** Disables the buttons while the next page loads. */
  busy?: boolean;
  className?: string;
}

/**
 * Footer for a paged table: "Showing 1-50 of 120 clients", Previous / Next and "Page 1 of 3".
 * Renders nothing when everything fits on one page.
 */
export function Pagination({ page, total, onPageChange, pageSize = PAGE_SIZE, noun = "rows", busy = false, className }: PaginationProps) {
  if (total <= pageSize) return null;
  const pages = pageCount(total, pageSize);
  const current = clampPage(page, total, pageSize);
  const { from, to } = pageRange(current, total, pageSize);
  return (
    <nav aria-label={`${noun} pages`} className={cn("flex flex-wrap items-center justify-between gap-3 pt-2 text-sm", className)}>
      <p className="text-muted-foreground" aria-live="polite">
        Showing {from}-{to} of {total} {noun}
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || current <= 1}
          onClick={() => onPageChange(current - 1)}
          aria-label="Previous page"
          className="gap-1"
        >
          <ChevronLeft className="h-4 w-4" /> Previous
        </Button>
        <span className="text-muted-foreground tabular-nums">Page {current} of {pages}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || current >= pages}
          onClick={() => onPageChange(current + 1)}
          aria-label="Next page"
          className="gap-1"
        >
          Next <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </nav>
  );
}
