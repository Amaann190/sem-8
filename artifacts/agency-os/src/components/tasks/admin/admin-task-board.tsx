import { useState } from "react";
import { CheckSquare, Eye, EyeOff, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { COLUMNS, COL_STYLE } from "../task-constants";
import type { LightboxState, TaskRow } from "../task-types";
import { AdminTaskCard } from "./admin-task-card";
import { PAGE_SIZE } from "@/lib/paging";

interface Props {
  /** Tasks of one board column, already filtered and sorted. */
  tasksFor: (status: string) => TaskRow[];
  completedCount: number;
  hideCompleted: boolean;
  onShowCompleted: () => void;
  today: string;
  isManager: boolean;
  busy: boolean;
  onAdd: (status: string) => void;
  onDrop: (taskId: string, status: string) => void;
  onMarkDone: (task: TaskRow) => void;
  onEdit: (task: TaskRow) => void;
  onDelete: (task: TaskRow) => void;
  onApproveReview: (task: TaskRow) => void;
  onRequestRevisions: (task: TaskRow) => void;
  onOpenLightbox: (state: LightboxState) => void;
}

/** The kanban board (To Do / In Progress / Blocked / In Review / Done). */
export function AdminTaskBoard({
  tasksFor, completedCount, hideCompleted, onShowCompleted, today, isManager, busy, onAdd, onDrop, onMarkDone, onEdit,
  onDelete, onApproveReview, onRequestRevisions, onOpenLightbox,
}: Props) {
  const [dragging, setDragging] = useState<string | null>(null);
  // A board cannot be paged, so a long column shows its first 50 cards and a button for the rest.
  const [shown, setShown] = useState<Record<string, number>>({});

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 items-start">
      {COLUMNS.map((col) => {
        const colTasks = tasksFor(col.key);
        const limit = shown[col.key] ?? PAGE_SIZE;
        const doneHidden = col.key === "DONE" && hideCompleted;
        return (
          <div
            key={col.key}
            className={cn("rounded-xl border border-border bg-muted/30 border-t-2 overflow-hidden", COL_STYLE[col.key])}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging) {
                onDrop(dragging, col.key);
                setDragging(null);
              }
            }}
          >
            <div className="flex items-center justify-between px-3 py-2.5 bg-card/60 border-b border-border/50">
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold">{col.label}</p>
                <span className="inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                  {doneHidden ? `${completedCount} hidden` : colTasks.length}
                </span>
              </div>
              <Button aria-label="Add task to this column"
                size="icon" variant="ghost" className="h-6 w-6 text-muted-foreground hover:text-foreground"
                onClick={() => onAdd(col.key)}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="p-2 space-y-2 min-h-16">
              {colTasks.slice(0, limit).map((task) => (
                <AdminTaskCard
                  key={task.id}
                  task={task}
                  today={today}
                  isManager={isManager}
                  busy={busy}
                  onDragStart={setDragging}
                  onDragEnd={() => setDragging(null)}
                  onMarkDone={onMarkDone}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onApproveReview={onApproveReview}
                  onRequestRevisions={onRequestRevisions}
                  onOpenLightbox={onOpenLightbox}
                />
              ))}

              {colTasks.length > limit && (
                <Button
                  type="button" variant="outline" size="sm" className="w-full text-xs"
                  onClick={() => setShown((s) => ({ ...s, [col.key]: limit + PAGE_SIZE }))}
                >
                  Show {Math.min(PAGE_SIZE, colTasks.length - limit)} more ({colTasks.length - limit} hidden)
                </Button>
              )}

              {doneHidden ? (
                <div className="flex flex-col items-center justify-center py-6 px-3 text-center text-muted-foreground border border-dashed border-border/80 rounded-lg bg-card/40 space-y-2">
                  <EyeOff className="h-5 w-5 opacity-40 text-muted-foreground" />
                  <div>
                    <p className="text-xs font-semibold text-foreground">Completed Tasks Hidden</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {completedCount} task{completedCount === 1 ? "" : "s"} marked as done
                    </p>
                  </div>
                  <Button size="sm" variant="outline" className="h-6 text-xs px-2 font-semibold" onClick={onShowCompleted}>
                    <Eye className="h-2.5 w-2.5 mr-1" /> Show Done
                  </Button>
                </div>
              ) : colTasks.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
                  <CheckSquare className="h-6 w-6 mb-1.5" />
                  <p className="text-xs font-medium">No tasks</p>
                  <p className="text-xs mt-0.5">Drag here or click +</p>
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
