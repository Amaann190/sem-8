import {
  Calendar, Clock, Edit3, ExternalLink, Eye, FileText, Image as ImageIcon, Paperclip, Play, Send, Undo2,
  Video as VideoIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { isMediaImage, isMediaVideo } from "@/components/ui/media-lightbox";
import { cn } from "@/lib/utils";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { PRIORITY_CONFIG, isCompletedTask } from "../task-constants";
import { formatTaskDay, isOverdueTask } from "../task-dates";
import { DescriptionTooltip } from "../task-shared-ui";
import { TaskBrief } from "../task-brief";
import type { LightboxState, TaskAttachmentItem, TaskRow } from "../task-types";
import { clickable } from "@/lib/a11y";

interface Props {
  task: TaskRow;
  today: string;
  busy: boolean;
  onStatusChange: (taskId: string, status: string) => void;
  onOpenEdit: (task: TaskRow) => void;
  onOpenLightbox: (state: LightboxState) => void;
}

function AttachedWork({ task, onOpenLightbox }: { task: TaskRow; onOpenLightbox: Props["onOpenLightbox"] }) {
  const attList: TaskAttachmentItem[] = task.attachments ?? [];
  if (attList.length === 0) return null;
  const firstMedia = attList.find((a) => isMediaImage(a.filename || a.url) || isMediaVideo(a.filename || a.url));
  const isImg = firstMedia ? isMediaImage(firstMedia.filename || firstMedia.url) : false;
  const open = (subtitle: string) =>
    onOpenLightbox({ open: true, items: attList, title: task.title, subtitle });
  const deliverablesSubtitle = `${task.projectName || "Task"} • Deliverables`;

  return (
    <div className="space-y-1.5 p-2 rounded-lg bg-primary/5 border border-primary/15">
      <span className="text-xs font-bold text-foreground flex items-center justify-between">
        <span className="flex items-center gap-1">🎨 Attached Work ({attList.length}):</span>
        <button type="button" onClick={() => open(deliverablesSubtitle)} className="text-xs text-primary hover:underline font-semibold">
          View All
        </button>
      </span>

      {firstMedia && (
        <div
          className="relative w-full aspect-video max-h-36 rounded-md overflow-hidden bg-muted/40 border border-border/70 group/thumb cursor-pointer hover:border-primary/80 transition-all shadow-2xs my-1"
          {...clickable(() => open(deliverablesSubtitle))}
        >
          {isImg ? (
            <img
              src={firstMedia.url}
              alt={firstMedia.filename}
              className="w-full h-full object-cover transition-transform group-hover/thumb:scale-105"
              loading="lazy"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900 text-white gap-1">
              <VideoIcon className="h-6 w-6 text-primary" />
              <span className="text-xs font-semibold">Video Deliverable</span>
            </div>
          )}
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover/thumb:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 transition-opacity flex items-center justify-center gap-1.5 text-white">
            <Eye className="h-4 w-4" />
            <span className="text-xs font-bold">Inspect</span>
          </div>
          <div className="absolute bottom-1 left-1 bg-black/75 backdrop-blur-xs text-white text-xs font-medium px-1.5 py-0.5 rounded flex items-center gap-1 max-w-[70%] truncate">
            {isImg ? <ImageIcon className="h-2.5 w-2.5 shrink-0" /> : <VideoIcon className="h-2.5 w-2.5 shrink-0" />}
            <span className="truncate">{firstMedia.filename}</span>
          </div>
          {attList.length > 1 && (
            <span className="absolute bottom-1 right-1 bg-primary text-primary-foreground text-xs font-bold px-1.5 py-0.5 rounded shadow-xs">
              +{attList.length - 1} more
            </span>
          )}
        </div>
      )}

      <div className="flex items-center gap-1.5 flex-wrap">
        {attList.map((att) => (
          <button
            key={att.id}
            type="button"
            onClick={() => open(att.filename)}
            className="flex items-center gap-1.5 text-xs px-2 py-0.5 rounded bg-background border border-border/60 hover:border-primary font-medium text-foreground transition-all"
          >
            {isMediaImage(att.filename || att.url) ? (
              <ImageIcon className="h-3 w-3 text-primary" />
            ) : (
              <FileText className="h-3 w-3 text-primary" />
            )}
            <span className="max-w-[100px] truncate">{att.filename}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** One of "My Assigned Tasks" for an employee: quick status buttons, attachments, deliverable link. */
export function EmployeeAssignedTaskCard({ task, today, busy, onStatusChange, onOpenEdit, onOpenLightbox }: Props) {
  const pc = PRIORITY_CONFIG[task.priority ?? "MEDIUM"] ?? PRIORITY_CONFIG.MEDIUM;
  const overdue = isOverdueTask(task, today);
  const deliverableUrl = task.deliverables && /^https?:\/\//i.test(task.deliverables.trim()) ? safeHttpUrl(task.deliverables) : null;

  const card = (
    <Card
      className={cn(
        "transition-all duration-200 border bg-card hover:shadow-xs group relative",
        overdue ? "border-rose-300 dark:border-rose-900/60 bg-rose-50/10 dark:bg-rose-950/5 border-l-[3px] border-l-rose-500" : "border-border",
      )}
    >
      <div className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Badge variant="outline" className={cn("text-xs px-1.5 py-0", pc.className)}>{pc.label}</Badge>
              {task.clientName && (
                <Badge className="text-xs px-1.5 py-0 font-semibold bg-primary/10 text-primary border-primary/20 hover:bg-primary/15">
                  {task.clientName}
                </Badge>
              )}
              {task.projectName && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Badge variant="secondary" className="text-xs px-1.5 py-0 font-medium">{task.projectName}</Badge>
                  {task.subprojectName && (
                    <span className="text-xs text-primary bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded font-medium inline-flex items-center gap-0.5">
                      ↳ {task.subprojectName}
                    </span>
                  )}
                </div>
              )}
              {task.approvalStatus === "MODIFIED" && (
                <Badge className="bg-blue-100 text-blue-800 border-blue-200 text-xs px-1.5 py-0 dark:bg-blue-950/40 dark:text-blue-400">
                  Modified by Admin
                </Badge>
              )}
              {task.status === "IN_REVIEW" && (
                <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-xs px-1.5 py-0 dark:bg-amber-950/40 dark:text-amber-400">
                  Awaiting manager approval
                </Badge>
              )}
              {task.status === "BLOCKED" && (
                <Badge className="bg-rose-100 text-rose-800 border-rose-200 text-xs px-1.5 py-0 dark:bg-rose-950/40 dark:text-rose-400">
                  Blocked
                </Badge>
              )}
            </div>
            <h3 className="text-base font-semibold leading-snug pt-1 text-foreground">{task.title}</h3>
          </div>

          {/* Interactive Status Selector & Quick Action Buttons */}
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            {task.status === "TODO" && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                className="h-8 text-xs gap-1 border-blue-500/40 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/20 font-semibold"
                onClick={() => onStatusChange(task.id, "IN_PROGRESS")}
                title="Start working on this task"
              >
                <Play className="h-3 w-3 fill-current text-blue-600" /> Start
              </Button>
            )}
            {task.status === "IN_PROGRESS" && (
              <>
                <Button
                  size="sm"
                  disabled={busy}
                  className="h-8 text-xs gap-1 bg-amber-700 hover:bg-amber-800 text-white font-semibold shadow-xs"
                  onClick={() => onStatusChange(task.id, "IN_REVIEW")}
                  title="Send task for manager review"
                >
                  <Send className="h-3 w-3" /> Send for Review
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  className="h-8 text-xs gap-1 text-muted-foreground hover:text-foreground"
                  onClick={() => onStatusChange(task.id, "TODO")}
                  title="Started by mistake? Move back to To Do"
                >
                  <Undo2 className="h-3 w-3" /> To Do
                </Button>
              </>
            )}
            {task.status === "IN_REVIEW" && (
              <>
                <Badge className="bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800 text-xs px-2 py-1 font-semibold gap-1">
                  <Clock className="h-3 w-3" /> In Review
                </Badge>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="h-8 text-xs gap-1 border-amber-400/50 text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40 font-semibold"
                  onClick={() => onStatusChange(task.id, "IN_PROGRESS")}
                  title="Sent for review by mistake? Resume work and edit"
                >
                  <Undo2 className="h-3 w-3" /> Resume Work
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs gap-1 border-primary/40 text-primary hover:bg-primary/10 font-semibold"
              onClick={() => onOpenEdit(task)}
              title="Upload artwork, graphics, or design files"
            >
              <Paperclip className="h-3 w-3" /> Upload Work
            </Button>
            <Button aria-label="Edit notes & progress details"
              size="icon"
              variant="ghost"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              onClick={() => onOpenEdit(task)}
              data-testid={`employee-edit-btn-${task.id}`}
              title="Edit notes & progress details"
            >
              <Edit3 className="h-4 w-4" />
            </Button>
            <Select
              value={isCompletedTask(task.status) ? "IN_REVIEW" : (task.status ?? "TODO")}
              disabled={busy}
              onValueChange={(newVal: string) => onStatusChange(task.id, newVal)}
            >
              <SelectTrigger aria-label="Task status" className="w-32 h-8 text-xs font-semibold">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="TODO" className="text-xs">To Do</SelectItem>
                <SelectItem value="IN_PROGRESS" className="text-xs">In Progress</SelectItem>
                <SelectItem value="BLOCKED" className="text-xs">Blocked</SelectItem>
                <SelectItem value="IN_REVIEW" className="text-xs">Send for Review</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <AttachedWork task={task} onOpenLightbox={onOpenLightbox} />

        {/* Design / Deliverable Link */}
        {task.deliverables && (
          <div className="text-xs">
            {deliverableUrl ? (
              <a
                href={deliverableUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline bg-primary/10 px-2 py-1 rounded border border-primary/20"
              >
                <ExternalLink className="h-3 w-3" /> View Design Link (Figma/Drive)
              </a>
            ) : (
              <p className="text-xs text-muted-foreground bg-muted/30 p-2 rounded border border-border/30">
                <span className="font-semibold text-foreground">Deliverable:</span> {task.deliverables}
              </p>
            )}
          </div>
        )}

        {task.description && (
          <p className="text-sm text-muted-foreground bg-muted/20 p-2.5 rounded-lg border border-border/30 font-normal">
            {task.description}
          </p>
        )}

        <TaskBrief task={task} />

        {!!task.coAssigneeNames?.length && (
          <p className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Team: </span>
            {[task.assigneeName, ...task.coAssigneeNames].filter(Boolean).join(", ")}
          </p>
        )}

        <div className="flex items-center justify-between text-xs pt-2.5 border-t border-border/40 text-muted-foreground flex-wrap gap-2">
          <div className="flex items-center gap-1 text-xs">
            <span className="font-semibold text-foreground">Assigned by:</span>
            <span>{task.approvedByName || task.requestedByName || "Admin"}</span>
          </div>

          {task.dueDate && (
            <div className={cn("flex items-center gap-1.5 text-xs", overdue ? "text-rose-700 dark:text-rose-400 font-semibold" : "")}>
              <Calendar className="h-3.5 w-3.5" />
              <span>Due {formatTaskDay(task.dueDate, true)}</span>
              {overdue && <span className="bg-rose-100 text-rose-700 text-xs px-1 rounded-full uppercase font-bold tracking-wider dark:bg-rose-950 dark:text-rose-400">Overdue</span>}
            </div>
          )}
        </div>
      </div>
    </Card>
  );

  return <DescriptionTooltip description={task.description}>{card}</DescriptionTooltip>;
}
