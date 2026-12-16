import { useState } from "react";
import { format } from "date-fns";
import { ArrowRight, Check, Clock, ExternalLink, Eye, FileText, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { cn } from "@/lib/utils";
import type { AdminStats, DashboardAttachment, ReviewTask } from "../dashboard-types";
import { RevisionRemarksDialog } from "../revision-remarks-dialog";
import { ArtworkPreviewDialog, isImageFile } from "./artwork-preview-dialog";
import { clickable } from "@/lib/a11y";

export function TasksInReviewAdminSection({
  stats,
  navigate,
  onApproveTask,
  onRequestChanges,
  actingTaskIds,
}: {
  stats: AdminStats;
  navigate: (path: string) => void;
  onApproveTask: (taskId: string) => void;
  onRequestChanges: (taskId: string, rejectionReason?: string) => void;
  /** Tasks with a request in flight; only those buttons are disabled. */
  actingTaskIds?: ReadonlySet<string>;
}) {
  const tasksInReview: ReviewTask[] = stats?.tasksInReview || [];
  const [revisionTask, setRevisionTask] = useState<ReviewTask | null>(null);
  const [previewMedia, setPreviewMedia] = useState<DashboardAttachment | null>(null);

  if (tasksInReview.length === 0) return null;

  return (
    <>
      <Card className="bg-card border-amber-500/40 shadow-xs overflow-hidden">
        <CardHeader className="pb-3 bg-amber-500/5 border-b border-amber-500/20 flex flex-row items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-400">
              <Clock className="h-4 w-4" />
            </div>
            <div>
              <CardTitle className="text-base font-bold flex items-center gap-2 text-foreground">
                Tasks Sent for Review
                <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30 text-xs font-bold">
                  {tasksInReview.length} awaiting approval
                </Badge>
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                Review work & graphic deliverables submitted by team members before making them Done.
              </p>
            </div>
          </div>
          <Button variant="ghost" size="sm" className="text-xs h-7 gap-1" onClick={() => navigate("/tasks")}>
            Kanban Board <ArrowRight className="h-3 w-3" />
          </Button>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {tasksInReview.map((task) => {
              const isActing = actingTaskIds?.has(task.id) ?? false;
              const attachments = task.attachments || [];
              const isLink = !!task.deliverables && (task.deliverables.startsWith("http://") || task.deliverables.startsWith("https://"));

              return (
                <div
                  key={task.id}
                  className="p-3.5 rounded-lg border border-border/80 bg-muted/15 hover:bg-muted/30 transition-all space-y-3 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-primary truncate flex items-center gap-1">
                        👤 {task.assigneeName || "Team Member"}
                      </span>
                      {task.priority && (
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-xs px-1.5 py-0 uppercase font-bold",
                            task.priority === "HIGH" || task.priority === "URGENT"
                              ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                              : "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20",
                          )}
                        >
                          {task.priority}
                        </Badge>
                      )}
                    </div>
                    <h4 className="text-sm font-bold text-foreground leading-snug line-clamp-2">{task.title}</h4>
                    {task.projectName && <p className="text-xs text-muted-foreground">📁 {task.projectName}</p>}
                    {task.description && (
                      <p className="text-xs text-muted-foreground line-clamp-2 bg-background/60 p-2 rounded border border-border/40">{task.description}</p>
                    )}

                    {attachments.length > 0 && (
                      <div className="space-y-1.5 pt-1.5 border-t border-border/40">
                        <span className="text-xs font-bold text-foreground flex items-center gap-1">🎨 Uploaded Work ({attachments.length}):</span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {attachments.map((att) => (
                            <div
                              key={att.id}
                              {...clickable(() => setPreviewMedia(att))}
                              className="group relative aspect-video rounded border border-border/60 bg-background overflow-hidden cursor-pointer hover:border-primary transition-all flex items-center justify-center shadow-2xs"
                              title={`Click to inspect ${att.filename}`}
                            >
                              {isImageFile(att.filename, att.url) ? (
                                <img src={att.url ?? undefined} alt={att.filename ?? ""} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                              ) : (
                                <FileText className="h-5 w-5 text-primary" />
                              )}
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 transition-opacity flex items-center justify-center">
                                <Eye className="h-3.5 w-3.5 text-white" />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {task.deliverables && (
                      <div className="pt-1">
                        {isLink ? (
                          <a
                            href={safeHttpUrl(task.deliverables) ?? undefined}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline bg-primary/10 px-2 py-1 rounded border border-primary/20"
                          >
                            <ExternalLink className="h-3 w-3" /> View Design Link (Figma/Drive)
                          </a>
                        ) : (
                          <p className="text-xs text-foreground font-medium bg-muted/40 p-1.5 rounded border border-border/40 line-clamp-2">
                            📦 <span className="font-semibold">Deliverable:</span> {task.deliverables}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{task.dueDate ? `Due ${format(new Date(task.dueDate), "dd MMM")}` : "No due date"}</span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isActing}
                        className="h-7 text-xs px-2 text-rose-700 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/20 border-rose-300 font-semibold"
                        onClick={() => setRevisionTask(task)}
                        title="Reject artwork / Request changes"
                      >
                        <Undo2 className="h-3 w-3 mr-1" /> Reject / Revise
                      </Button>
                      <Button
                        size="sm"
                        disabled={isActing}
                        className="h-7 text-xs px-2.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold shadow-xs"
                        onClick={() => onApproveTask(task.id)}
                        title="Approve work & mark as Done"
                      >
                        <Check className="h-3 w-3 mr-1" /> Approve (Done)
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <RevisionRemarksDialog
        task={revisionTask}
        onCancel={() => setRevisionTask(null)}
        onConfirm={(task, reason) => {
          onRequestChanges(task.id, reason);
          setRevisionTask(null);
        }}
      />
      <ArtworkPreviewDialog media={previewMedia} onClose={() => setPreviewMedia(null)} />
    </>
  );
}
