import { safeHttpUrl } from "@/lib/pdf-utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  Clock, Video, MapPin, Trash2, ExternalLink, FolderKanban, MoreVertical, Edit3, Copy, CheckCircle, XCircle, Eye, Clapperboard, RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  getMeetingDisplayTitle,
  MeetingItem,
  formatDateTime,
  isShootMeeting,
  parseMeetingDescription,
} from "./meeting-helpers";

export function MeetingStatusBadge({ status, endTime }: { status: string; endTime?: string }) {
  if (status === "SCHEDULED" && endTime && new Date(endTime).getTime() < Date.now()) {
    return <Badge className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20 hover:bg-amber-500/20 font-semibold text-xs">Needs closing</Badge>;
  }
  switch (status) {
    case "SCHEDULED":
      return <Badge className="bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20 hover:bg-blue-500/20 font-semibold text-xs">Upcoming</Badge>;
    case "COMPLETED":
      return <Badge className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20 font-semibold text-xs">Completed</Badge>;
    case "CANCELLED":
      return <Badge className="bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20 hover:bg-rose-500/20 font-semibold text-xs">Cancelled</Badge>;
    default:
      return <Badge variant="outline" className="text-xs">{status}</Badge>;
  }
}

export interface MeetingCardProps {
  m: MeetingItem;
  canManage: boolean;
  statusPending: boolean;
  onView: (m: MeetingItem) => void;
  onEdit: (m: MeetingItem) => void;
  onDelete: (m: MeetingItem) => void;
  onStatus: (m: MeetingItem, status: string) => void;
  onCopyLink: (link: string) => void;
}

export function MeetingCard({ m, canManage, statusPending, onView, onEdit, onDelete, onStatus, onCopyLink }: MeetingCardProps) {
    const isShoot = isShootMeeting(m);
    const { description: plainDesc, shootDetails } = parseMeetingDescription(m.description);
    return (
      <Card
        className={cn(
          "shadow-2xs border transition-all flex flex-col justify-between overflow-hidden group bg-card",
          isShoot
            ? "border-violet-300 dark:border-violet-800 hover:border-violet-500 bg-violet-50/15 dark:bg-violet-950/10"
            : "border-border hover:border-primary/40"
        )}
      >
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              {<MeetingStatusBadge status={m.status} endTime={m.endTime} />}
              {isShoot && (
                <Badge className="text-xs bg-violet-600 hover:bg-violet-700 text-white border-violet-500 font-bold gap-1 shadow-2xs">
                  <Clapperboard className="h-3 w-3" />
                  {shootDetails?.category ? `Shoot · ${shootDetails.category}` : "Shoot"}
                </Badge>
              )}
              {m.clientName && (
                <Tooltip>
                  <TooltipTrigger>
                    <span className="text-xs text-muted-foreground font-medium bg-muted/50 px-2 py-0.5 rounded-md truncate max-w-[130px] block border border-border">
                      🏢 {m.clientName}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{m.clientName}</TooltipContent>
                </Tooltip>
              )}
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger className="focus:outline-none">
                <Button aria-label="Meeting actions" variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-foreground rounded-lg">
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={() => onView(m)}>
                  <Eye className="h-4 w-4 mr-2 text-blue-600 dark:text-blue-400" /> View Details & Specs
                </DropdownMenuItem>

                {m.meetingLink && (
                  <DropdownMenuItem onClick={() => onCopyLink(m.meetingLink!)}>
                    <Copy className="h-4 w-4 mr-2 text-indigo-600 dark:text-indigo-400" /> Copy Video Link
                  </DropdownMenuItem>
                )}

                {canManage && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => onEdit(m)}>
                      <Edit3 className="h-4 w-4 mr-2 text-amber-700 dark:text-amber-400" /> {isShoot ? "Edit Shoot Specs" : "Edit Meeting"}
                    </DropdownMenuItem>

                    {m.status === "SCHEDULED" && (
                      <DropdownMenuItem disabled={statusPending} onClick={() => onStatus(m, "COMPLETED")}>
                        <CheckCircle className="h-4 w-4 mr-2 text-emerald-700 dark:text-emerald-400" /> Mark as Completed
                      </DropdownMenuItem>
                    )}

                    {m.status === "SCHEDULED" && (
                      <DropdownMenuItem disabled={statusPending} onClick={() => onStatus(m, "CANCELLED")}>
                        <XCircle className="h-4 w-4 mr-2 text-orange-700 dark:text-orange-400" /> Cancel {isShoot ? "Shoot" : "Meeting"}
                      </DropdownMenuItem>
                    )}

                    {m.status !== "SCHEDULED" && (
                      <DropdownMenuItem disabled={statusPending} onClick={() => onStatus(m, "SCHEDULED")}>
                        <RotateCcw className="h-4 w-4 mr-2 text-blue-600 dark:text-blue-400" /> Reopen {isShoot ? "Shoot" : "Meeting"}
                      </DropdownMenuItem>
                    )}

                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => onDelete(m)}
                      className="text-rose-700 dark:text-rose-400 focus:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4 mr-2" /> Delete {isShoot ? "Shoot" : "Meeting"}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <CardTitle
            className="text-base font-semibold mt-2 leading-snug cursor-pointer hover:text-primary transition-colors line-clamp-2"
            onClick={() => onView(m)}
          >
            {getMeetingDisplayTitle(m.title)}
          </CardTitle>
        </CardHeader>

        <CardContent className="space-y-3 text-xs flex-1 flex flex-col justify-between">
          <div>
            {plainDesc && (
              <p className="text-muted-foreground line-clamp-2 mb-2 leading-relaxed">
                {plainDesc}
              </p>
            )}

            {shootDetails && (
              <div className="rounded-lg border border-violet-200/80 bg-violet-50/70 dark:border-violet-900/60 dark:bg-violet-950/30 p-2.5 space-y-1 text-xs mb-2">
                {shootDetails.objective && (
                  <p className="line-clamp-1 text-foreground/90">
                    <span className="font-semibold text-violet-700 dark:text-violet-300">Goal: </span>
                    {shootDetails.objective}
                  </p>
                )}
                {shootDetails.equipment && (
                  <p className="line-clamp-1 text-muted-foreground">
                    <span className="font-semibold text-violet-700 dark:text-violet-300">Gear: </span>
                    {shootDetails.equipment}
                  </p>
                )}
                {shootDetails.deliverables && (
                  <p className="line-clamp-1 text-muted-foreground">
                    <span className="font-semibold text-violet-700 dark:text-violet-300">Outputs: </span>
                    {shootDetails.deliverables}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5 text-foreground/90 font-medium">
              <div className="flex items-center gap-2">
                <Clock className="h-3.5 w-3.5 text-primary shrink-0" />
                <span>
                  {formatDateTime(m.startTime, "dd MMM yyyy, HH:mm")} ({m.durationMinutes} mins)
                </span>
              </div>

              {m.meetingLink && (
                <div className="flex items-center gap-2 min-w-0">
                  <Video className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <a
                    href={safeHttpUrl(m.meetingLink) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 hover:underline flex items-center gap-1 font-semibold truncate"
                  >
                    Join Video Call <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                </div>
              )}

              {m.location && (
                <div className="flex items-center gap-2">
                  <MapPin className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                  <span className="truncate">{m.location}</span>
                </div>
              )}

              {m.projectName && (
                <div className="flex items-center gap-2 min-w-0">
                  <FolderKanban className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                  <Tooltip>
                    <TooltipTrigger className="text-left truncate">
                      <span className="truncate block">{m.projectName}</span>
                    </TooltipTrigger>
                    <TooltipContent>{m.projectName}</TooltipContent>
                  </Tooltip>
                </div>
              )}
            </div>
          </div>

          {m.attendees && m.attendees.length > 0 && (
            <div className="pt-2 border-t border-border mt-2">
              <div className="flex items-center justify-between text-xs text-muted-foreground font-semibold mb-1.5">
                <span className="uppercase tracking-wider">{isShootMeeting(m) ? "Assigned crew" : "Attendees"} ({m.attendees.length})</span>
                <span>Organizer: {m.organizerName}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {m.attendees.slice(0, 3).map((att) => (
                  <Badge key={att.id} variant="secondary" className="text-xs py-0 px-1.5 font-normal truncate max-w-[120px]">
                    {att.name}
                  </Badge>
                ))}
                {m.attendees.length > 3 && (
                  <Badge variant="outline" className="text-xs py-0 px-1.5 text-muted-foreground font-medium">
                    +{m.attendees.length - 3} more
                  </Badge>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
  );
}
