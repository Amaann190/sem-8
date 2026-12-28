import {
  Calendar, CheckCircle2, Edit3, ExternalLink, Eye, FileText, Image as ImageIcon, RotateCcw, Trash2,
  Video as VideoIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isMediaImage, isMediaVideo } from "@/components/ui/media-lightbox";
import { cn } from "@/lib/utils";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { PRIORITY_CONFIG, isCompletedTask } from "../task-constants";
import { formatTaskDay, isOverdueTask } from "../task-dates";
import { DescriptionTooltip } from "../task-shared-ui";
import type { LightboxState, TaskAttachmentItem, TaskRow } from "../task-types";
import { clickable } from "@/lib/a11y";

interface Props {
  task: TaskRow;
  today: string;
  isManager: boolean;
  /** An update is in flight: the quick actions are disabled so a double click cannot send it twice. */
  busy: boolean;
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  onMarkDone: (task: TaskRow) => void;
  onEdit: (task: TaskRow) => void;
  onDelete: (task: TaskRow) => void;
  onApproveReview: (task: TaskRow) => void;
  onRequestRevisions: (task: TaskRow) => void;
  onOpenLightbox: (state: LightboxState) => void;
}

function AttachmentPreview({ task, onOpenLightbox }: { task: TaskRow; onOpenLightbox: Props["onOpenLightbox"] }) {
  const attList: TaskAttachmentItem[] = task.attachments ?? [];
  if (attList.length === 0) return null;
  const firstMedia = attList.find((a) => isMediaImage(a.filename || a.url) || isMediaVideo(a.filename || a.url));
  const isImg = firstMedia ? isMediaImage(firstMedia.filename || firstMedia.url) : false;

  if (firstMedia) {
    return (
      <div
        className="relative w-full aspect-video rounded-md overflow-hidden bg-muted/40 border border-border/70 group/thumb cursor-pointer hover:border-primary/80 transition-all shadow-2xs my-1"
        {...clickable((e) => {
          e.stopPropagation();
          onOpenLightbox({
            open: true,
            items: attList,
            title: task.title,
            subtitle: `${task.projectName || "Task"} • ${task.assigneeName || "Deliverable"}`,
            task,
          });
        })}
        title="Click to preview artwork in full resolution"
      >
        {isImg ? (
          <img
            src={firstMedia.url}
            alt={firstMedia.filename || task.title}
            className="w-full h-full object-cover transition-transform group-hover/thumb:scale-105"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center bg-slate-900 text-white gap-1">
            <VideoIcon className="h-5 w-5 text-primary" />
            <span className="text-xs font-semibold">Video Deliverable</span>
          </div>
        )}

        {/* Hover overlay with zoom icon */}
        <div className="absolute inset-0 bg-black/45 opacity-0 group-hover/thumb:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 transition-opacity flex items-center justify-center gap-1 text-white">
          <Eye className="h-3.5 w-3.5" />
          <span className="text-xs font-bold">Inspect Work</span>
        </div>

        {/* Filename pill */}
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
    );
  }

  return (
    <div
      className="flex items-center justify-between gap-1.5 p-1.5 my-1 rounded-md bg-muted/50 border border-border/60 hover:border-primary/40 cursor-pointer text-xs transition-colors"
      {...clickable((e) => {
        e.stopPropagation();
        onOpenLightbox({
          open: true,
          items: attList,
          title: task.title,
          subtitle: `${task.projectName || "Task"} • Document`,
          task,
        });
      })}
      title="Click to view file"
    >
      <div className="flex items-center gap-1 min-w-0">
        <FileText className="h-3 w-3 text-primary shrink-0" />
        <span className="truncate max-w-[120px] font-medium">{attList[0].filename}</span>
      </div>
      <span className="text-xs text-muted-foreground font-semibold">
        {attList.length > 1 ? `+${attList.length - 1} more` : "View"}
      </span>
    </div>
  );
}

/** One card of the admin kanban board. */
export function AdminTaskCard({
  task, today, isManager, busy, onDragStart, onDragEnd, onMarkDone, onEdit, onDelete, onApproveReview,
  onRequestRevisions, onOpenLightbox,
}: Props) {
  const pc = PRIORITY_CONFIG[task.priority ?? "MEDIUM"] ?? PRIORITY_CONFIG.MEDIUM;
  const overdue = isOverdueTask(task, today);
  const designLink = task.deliverables && /^https?:\/\//i.test(task.deliverables.trim()) ? safeHttpUrl(task.deliverables) : null;

  const card = (
    <div
      draggable
      onDragStart={() => onDragStart(task.id)}
      onDragEnd={onDragEnd}
      className={cn(
        "bg-card rounded-lg border p-3 shadow-xs cursor-pointer group space-y-2 transition-shadow hover:shadow-sm relative",
        overdue ? "border-rose-300 bg-rose-50/50 dark:bg-rose-950/10 border-l-[3px] border-l-rose-400" : "border-border",
      )}
    >
      <div className="flex items-start justify-between gap-1.5">
        <p className="text-sm font-medium leading-snug line-clamp-2 flex-1">{task.title}</p>
        <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity">
          {!isCompletedTask(task.status) && (
            <Button aria-label="Mark as done"
              size="icon" variant="ghost"
              className="h-5 w-5 text-emerald-700 dark:text-emerald-400 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/20"
              title={isManager ? "Mark as Done" : "Send for review (only managers can mark tasks as Done)"}
              disabled={busy}
              onClick={() => onMarkDone(task)}
            >
              <CheckCircle2 className="h-3 w-3" />
            </Button>
          )}
          <Button aria-label="Edit task"
            size="icon" variant="ghost"
            className="h-5 w-5 text-muted-foreground hover:text-foreground"
            onClick={() => onEdit(task)}
            data-testid={`edit-task-btn-${task.id}`}
          >
            <Edit3 className="h-3 w-3" />
          </Button>
          <Button aria-label="Delete task"
            size="icon" variant="ghost"
            className="h-5 w-5 text-destructive hover:text-destructive hover:bg-destructive/10"
            onClick={() => onDelete(task)}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {(task.clientName || task.projectName) && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {task.clientName && (
            <span className="text-xs font-semibold text-primary bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded inline-block">
              {task.clientName}
            </span>
          )}
          {task.projectName && (
            <p className="text-xs text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded inline-block">{task.projectName}</p>
          )}
          {task.subprojectName && (
            <span className="text-xs text-primary bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded font-medium inline-flex items-center gap-0.5">
              ↳ {task.subprojectName}
            </span>
          )}
        </div>
      )}

      {/* Deliverables / External Design Link / Attached Artwork */}
      {designLink && (
        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
          <a
            href={designLink}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 text-xs font-semibold px-1.5 py-0.5 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
            title={task.deliverables ?? undefined}
          >
            <ExternalLink className="h-2.5 w-2.5" /> Design Link
          </a>
        </div>
      )}

      <AttachmentPreview task={task} onOpenLightbox={onOpenLightbox} />

      <div className="pt-1.5 border-t border-border/40 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <Badge variant="outline" className={cn("text-xs border px-1.5 py-0 shrink-0", pc.className)}>
              {pc.label}
            </Badge>
            {task.approvalStatus === "MODIFIED" && (
              <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/30 dark:text-blue-300 shrink-0">
                Modified
              </Badge>
            )}
          </div>
          <div className="flex flex-col items-end gap-0.5 shrink-0 text-right">
            {task.dueDate && (
              <div className={cn("flex items-center gap-1 text-xs", overdue ? "text-rose-600 dark:text-rose-400 font-semibold" : "text-muted-foreground")}>
                <Calendar className="h-2.5 w-2.5 shrink-0" />
                {formatTaskDay(task.dueDate)}
              </div>
            )}
            {task.assigneeName && (
              <p
                className="text-xs text-muted-foreground truncate max-w-28 font-medium"
                title={[task.assigneeName, ...(task.coAssigneeNames ?? [])].join(", ")}
              >
                {task.assigneeName}
                {task.coAssigneeNames?.length ? ` +${task.coAssigneeNames.length}` : ""}
              </p>
            )}
          </div>
        </div>

        {task.status === "IN_REVIEW" && isManager && (
          <div className="flex items-center gap-1.5 pt-0.5" onClick={(e) => e.stopPropagation()}>
            <Button
              size="sm"
              className="flex-1 h-6 text-xs px-2 py-0 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold gap-1 shadow-xs"
              title="Approve task & mark as Done"
              disabled={busy}
              onClick={() => onApproveReview(task)}
            >
              <CheckCircle2 className="h-3 w-3" /> Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="flex-1 h-6 text-xs px-2 py-0 border-rose-300 text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/30 font-semibold gap-1"
              title="Request revisions / send back to In Progress"
              disabled={busy}
              onClick={() => onRequestRevisions(task)}
            >
              <RotateCcw className="h-3 w-3" /> Revisions
            </Button>
          </div>
        )}
      </div>
    </div>
  );

  return <DescriptionTooltip description={task.description}>{card}</DescriptionTooltip>;
}
