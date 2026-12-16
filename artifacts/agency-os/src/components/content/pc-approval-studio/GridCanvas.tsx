import { Camera, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatPostDate } from "./format-date";
import { gridMediaUrl, parseMediaUrl } from "./media";
import { useStudio } from "./studio-context";
import type { PostRecord } from "./types";

interface Props {
  displayedGridSlice: PostRecord[];
}

/** Wide "studio canvas" version of the client's grid. */
export function GridCanvas({ displayedGridSlice }: Props) {
  const { activePost, selectFromGrid, actions } = useStudio();
  if (!activePost) return null;

  return (
        <div className="w-full bg-card border rounded-2xl p-4 shadow-xl space-y-4">
          <div className="flex items-center justify-between border-b pb-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-primary/20 flex items-center justify-center font-bold text-primary text-sm">
                {activePost.clientName ? activePost.clientName.slice(0, 2).toUpperCase() : "BB"}
              </div>
              <div>
                <h4 className="text-sm font-bold">{activePost.clientName || "AGENCYOS Client"}</h4>
                <p className="text-[11px] text-muted-foreground">High-Density Studio Review Grid</p>
              </div>
            </div>
            <Badge variant="outline" className="text-xs">Studio Canvas Mode</Badge>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {displayedGridSlice.map((p, i) => {
              const mediaUrl = gridMediaUrl(p);
              const parsed = parseMediaUrl(mediaUrl);
              const isReel = p.format === "REEL" || p.contentType === "REEL";

              return (
                <Card
                  key={p.id || i}
                  onClick={() => selectFromGrid(p)}
                  className={cn(
                    "overflow-hidden cursor-pointer transition-all border group",
                    p.id === activePost.id
                      ? "ring-2 ring-primary border-primary shadow-lg"
                      : "hover:border-primary/50"
                  )}
                >
                  <div className="relative aspect-video bg-muted overflow-hidden">
                    {mediaUrl ? (
                      parsed.type !== "image" && (parsed.type === "video" || isReel || /\.(mp4|mov|webm|m4v)/i.test(mediaUrl)) ? (
                        <video
                          src={parsed.streamUrl || mediaUrl}
                          className="w-full h-full object-cover"
                          preload="metadata"
                          muted
                        />
                      ) : (
                        <img
                          src={parsed.thumbnailUrl ?? (parsed.previewUrl || mediaUrl)}
                          alt={p.title || "Post"}
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center p-2 text-center bg-muted/40">
                        <Camera className="h-6 w-6 text-muted-foreground/40 mb-1" />
                        <span className="text-[10px] text-muted-foreground font-medium">No media cut yet</span>
                      </div>
                    )}

                    <div className="absolute top-2 left-2 flex items-center gap-1">
                      <Badge variant="secondary" className="text-[9px] px-1.5 py-0 h-4 font-bold uppercase">
                        {p.format || "POST"}
                      </Badge>
                    </div>

                    <div className="absolute bottom-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={(e) => {
                          e.stopPropagation();
                          actions.pickTileUpload(p.id);
                        }}
                        className="h-6 text-[10px] px-2 gap-1 bg-black/75 hover:bg-black text-white"
                      >
                        <Upload className="h-3 w-3" /> Upload Cut
                      </Button>
                    </div>
                  </div>

                  <CardContent className="p-2.5 space-y-1.5">
                    <p className="font-bold text-xs line-clamp-1">{p.title || `Post #${i + 1}`}</p>
                    {p.conceptHook && (
                      <p className="text-[10px] text-muted-foreground line-clamp-1 italic">
                        "{p.conceptHook}"
                      </p>
                    )}
                    <div className="flex items-center justify-between text-[10px] pt-1 border-t">
                      <span className="text-muted-foreground">
                        {formatPostDate(p.scheduledAt, "MMM dd, yyyy") || "Unscheduled"}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[9px] px-1.5 py-0 h-4 font-semibold",
                          p.status === "ADMIN_APPROVED" || p.status === "SCHEDULED"
                            ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                            : p.status === "IN_REVIEW"
                            ? "border-amber-500/40 text-amber-600 dark:text-amber-400"
                            : "text-muted-foreground"
                        )}
                      >
                        {p.status || "IDEA"}
                      </Badge>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
  );
}
