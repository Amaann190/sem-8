import { Camera, ChevronDown, Film, Grid, Heart, Layers, Play, Plus, Search, Send, Upload, User } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatPostDate } from "./format-date";
import { gridMediaUrl, parseMediaUrl } from "./media";
import { creativeGate } from "../post-moves";
import { useStudio } from "./studio-context";
import type { PostRecord } from "./types";
import { clickable } from "@/lib/a11y";

interface Props {
  displayedGridSlice: PostRecord[];
  totalCount: number;
}

/** Instagram-profile style phone mock-up of the client's feed (layout preview; the numbers on it are placeholders). */
export function GridPhoneFrame({ displayedGridSlice, totalCount }: Props) {
  const { activePost, selectFromGrid, setCenterMode, actions, grid } = useStudio();
  const { showSafeZones } = grid;
  if (!activePost) return null;

  return (
    <div className="relative w-full max-w-[390px] rounded-[52px] p-[10px] bg-gradient-to-b from-neutral-700 via-neutral-850 to-neutral-950 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.6),0_0_0_1px_rgba(255,255,255,0.12)] ring-1 ring-black/80 select-none transition-all">
      {/* Speaker & Mic Edge Ridges */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-20 h-1 bg-neutral-900 rounded-b-md" />

      {/* Inner Screen Surface */}
      <div className="relative rounded-[42px] overflow-hidden bg-neutral-950 text-neutral-100 flex flex-col border border-neutral-800 shadow-inner">
        {/* iOS Top Status Bar + Dynamic Island */}
        <div className="relative pt-3 pb-2 px-6 flex items-center justify-between z-30">
          {/* Clock */}
          <span className="text-[12px] font-bold tracking-tight text-white/90">9:41</span>

          {/* Dynamic Island */}
          <div className="absolute left-1/2 -translate-x-1/2 top-2.5 w-26 h-5 bg-black rounded-full flex items-center justify-between px-2.5 ring-1 ring-white/10 shadow-md">
            <span className="h-2 w-2 rounded-full bg-neutral-900 border border-neutral-700 block" />
            <span className="h-2 w-2 rounded-full bg-blue-950/80 border border-blue-500/30 block" />
          </div>

          {/* Signal / Battery */}
          <div className="flex items-center gap-1.5 text-white/90">
            <div className="flex items-end gap-0.5 h-2.5">
              <span className="w-0.5 h-1 bg-white/90 rounded-xs" />
              <span className="w-0.5 h-1.5 bg-white/90 rounded-xs" />
              <span className="w-0.5 h-2 bg-white/90 rounded-xs" />
              <span className="w-0.5 h-2.5 bg-white/90 rounded-xs" />
            </div>
            <span className="text-xs font-bold">5G</span>
            <div className="w-4 h-2 border border-white/80 rounded-xs p-[1px] flex items-center">
              <div className="h-full w-2.5 bg-white rounded-xs" />
            </div>
          </div>
        </div>

        {/* Instagram Client Profile Header */}
        <div className="px-4 pt-1 pb-2 border-b border-neutral-800/80">
          {/* Profile Bar */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm tracking-tight truncate max-w-[170px]">
                {activePost.clientName
                  ? activePost.clientName.toLowerCase().replace(/[^a-z0-9]/g, "_")
                  : "client_official"}
              </span>
              <Badge className="h-3.5 px-1 text-xs bg-blue-600 hover:bg-blue-700 text-white border-0 font-bold">
                ✓
              </Badge>
              <ChevronDown className="h-3 w-3 text-neutral-400" />
            </div>
            <div className="flex items-center gap-3 text-neutral-200">
              <Plus className="h-4 w-4" />
              <Heart className="h-4 w-4" />
              <Send className="h-3.5 w-3.5 -rotate-45" />
            </div>
          </div>

          {/* Avatar & Follower Stats */}
          <div className="flex items-center justify-between gap-3 mb-2.5">
            {/* Story Ring Avatar */}
            <div className="p-[2.5px] rounded-full bg-gradient-to-tr from-amber-500 via-rose-500 to-purple-600 shrink-0">
              <div className="h-16 w-16 rounded-full bg-neutral-900 border-2 border-neutral-950 flex items-center justify-center font-bold text-white text-base">
                {activePost.clientName ? activePost.clientName.slice(0, 2).toUpperCase() : "AO"}
              </div>
            </div>

            <div className="flex items-center justify-around flex-1 text-center">
              <div>
                <div className="font-bold text-sm leading-tight text-white">
                  {totalCount}
                </div>
                <div className="text-xs text-neutral-400">Posts</div>
              </div>
              <div>
                <div className="font-bold text-sm leading-tight text-white">—</div>
                <div className="text-xs text-neutral-400">Followers</div>
              </div>
              <div>
                <div className="font-bold text-sm leading-tight text-white">—</div>
                <div className="text-xs text-neutral-400">Following</div>
              </div>
            </div>
          </div>

          {/* Bio & Links */}
          <div className="text-xs space-y-0.5">
            <p className="font-bold text-white text-xs">{activePost.clientName || "Agency OS Client"}</p>
            <p className="text-xs text-neutral-400">Layout preview only: follower counts are placeholders</p>
            
            
          </div>

          {/* Action Buttons */}
          <div className="grid grid-cols-3 gap-1.5 mt-2.5">
            <button
              type="button"
              className="h-7 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-semibold text-white flex items-center justify-center gap-1"
            >
              Following <ChevronDown className="h-3 w-3" />
            </button>
            <button
              type="button"
              className="h-7 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-semibold text-white flex items-center justify-center"
            >
              Message
            </button>
            <button
              type="button"
              className="h-7 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-semibold text-white flex items-center justify-center"
            >
              Contact
            </button>
          </div>

          {/* Story Highlights */}
          <div className="flex items-center gap-3 pt-3 overflow-x-auto no-scrollbar">
            {[
              { name: "Reels", icon: "🎬" },
              { name: "BTS", icon: "📸" },
              { name: "Launch", icon: "🚀" },
              { name: "Reviews", icon: "⭐" },
            ].map((h, hi) => (
              <div key={hi} className="flex flex-col items-center gap-1 shrink-0">
                <div className="p-[1.5px] rounded-full border border-neutral-700">
                  <div className="h-12 w-12 rounded-full bg-neutral-900 border border-neutral-950 flex items-center justify-center text-sm">
                    {h.icon}
                  </div>
                </div>
                <span className="text-xs text-neutral-400 font-medium">{h.name}</span>
              </div>
            ))}
          </div>

          {/* Profile Tabs */}
          <div className="grid grid-cols-3 pt-2 mt-2 border-t border-neutral-800/80 text-center">
            <div className="pb-1.5 border-b-2 border-white flex justify-center text-white">
              <Grid className="h-4 w-4" />
            </div>
            <div className="pb-1.5 flex justify-center text-neutral-500 hover:text-neutral-300">
              <Film className="h-4 w-4" />
            </div>
            <div className="pb-1.5 flex justify-center text-neutral-500 hover:text-neutral-300">
              <User className="h-4 w-4" />
            </div>
          </div>
        </div>

        {/* 3×3 Grid Tiles Container */}
        <div className="grid grid-cols-3 gap-[1.5px] bg-neutral-900/80 aspect-square">
          {displayedGridSlice.map((p, i) => {
            const mediaUrl = gridMediaUrl(p);
            const parsed = parseMediaUrl(mediaUrl);
            const isReel = p.format === "REEL" || p.contentType === "REEL";
            const isCarousel = p.format === "CAROUSEL" || p.contentType === "CAROUSEL" || (Array.isArray(p.mediaFiles) && p.mediaFiles.length > 1);

            const formatGradients: Record<string, string> = {
              REEL: "from-purple-950 via-slate-950 to-indigo-950 border-purple-500/20 text-purple-200",
              CAROUSEL: "from-pink-950 via-slate-950 to-rose-950 border-pink-500/20 text-pink-200",
              GRAPHIC: "from-blue-950 via-slate-950 to-cyan-950 border-blue-500/20 text-blue-200",
              POST: "from-zinc-900 via-neutral-950 to-black border-zinc-800 text-zinc-200",
            };
            const gradientClass = formatGradients[p.format || p.contentType || "POST"] || formatGradients.POST;

            return (
              <div
                key={p.id || i}
                {...clickable(() => selectFromGrid(p))}
                className={cn(
                  "relative aspect-square overflow-hidden cursor-pointer group bg-neutral-950 transition-all duration-150",
                  p.id === activePost.id
                    ? "ring-2 ring-primary ring-inset z-10"
                    : "hover:opacity-90"
                )}
              >
                {/* Fallback Aesthetic Card when media is absent */}
                <div className={cn("absolute inset-0 bg-gradient-to-br flex flex-col justify-between p-2 select-none", gradientClass)}>
                  <div className="flex items-center justify-between text-[8px] font-bold">
                    <span className="flex items-center gap-0.5 uppercase tracking-wider opacity-90">
                      {isReel ? <Film className="h-2.5 w-2.5" /> : isCarousel ? <Layers className="h-2.5 w-2.5" /> : <Camera className="h-2.5 w-2.5" />}
                      {p.format || p.contentType || "POST"}
                    </span>
                    {p.scheduledAt && (
                      <span className="text-[7.5px] bg-white/10 px-1 py-0.5 rounded opacity-80 font-mono">
                        {formatPostDate(p.scheduledAt, "dd MMM")}
                      </span>
                    )}
                  </div>

                  <div className="text-center my-auto px-0.5">
                    <p className="font-bold text-xs leading-tight text-white line-clamp-2">
                      {p.title || `Post #${i + 1}`}
                    </p>
                    {p.conceptHook && (
                      <p className="text-[8px] text-white/70 line-clamp-1 mt-0.5 italic">
                        "{p.conceptHook}"
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[8px] pt-1 border-t border-white/10">
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-[7px] px-1 py-0 h-3.5 border-0 font-semibold",
                        p.status === "ADMIN_APPROVED" || p.status === "SCHEDULED"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : p.status === "IN_REVIEW"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-white/10 text-white/70"
                      )}
                    >
                      {p.status || "IDEA"}
                    </Badge>
                    <button
                      type="button"
                      title={creativeGate(p).reason}
                      disabled={!creativeGate(p).ok}
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.pickTileUpload(p.id);
                      }}
                      className="text-[8px] text-violet-300 hover:text-white font-medium flex items-center gap-0.5 hover:underline"
                    >
                      <Upload className="h-2 w-2" /> Cut
                    </button>
                  </div>
                </div>

                {/* Render Media Cover if file exists */}
                {mediaUrl && (
                  <div className="absolute inset-0 w-full h-full z-1">
                    {parsed.type === "gdrive" ? (
                      <div className="relative w-full h-full">
                        <img
                          src={parsed.thumbnailUrl ?? parsed.previewUrl}
                          alt={p.title || "Post"}
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            (e.target as HTMLElement).style.display = "none";
                          }}
                        />
                      </div>
                    ) : parsed.type !== "image" && (parsed.type === "video" || isReel || /\.(mp4|mov|webm|m4v)/i.test(mediaUrl)) ? (
                      <div className="relative w-full h-full">
                        <video
                          src={parsed.streamUrl || mediaUrl}
                          className="w-full h-full object-cover pointer-events-none"
                          preload="metadata"
                          muted
                          playsInline
                        />
                      </div>
                    ) : (
                      <div className="relative w-full h-full">
                        <img
                          src={mediaUrl}
                          alt={p.title || "Post"}
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            (e.target as HTMLElement).style.display = "none";
                          }}
                        />
                      </div>
                    )}

                    {/* Format Icon in Top-Right */}
                    {isReel && (
                      <div className="absolute top-1.5 right-1.5 bg-black/60 backdrop-blur-xs p-1 rounded-md text-white">
                        <Film className="h-3 w-3" />
                      </div>
                    )}
                    {isCarousel && (
                      <div className="absolute top-1.5 right-1.5 bg-black/60 backdrop-blur-xs p-1 rounded-md text-white">
                        <Layers className="h-3 w-3" />
                      </div>
                    )}

                    {/* 9:16 Safe Zone Guides Overlay */}
                    {showSafeZones && (
                      <div className="absolute inset-0 pointer-events-none border border-emerald-400/40 z-2">
                        <div className="absolute top-1.5 left-1.5 right-1.5 h-3 border-b border-dashed border-emerald-400/50" />
                        <div className="absolute bottom-3 left-1.5 right-1.5 h-4 border-t border-dashed border-emerald-400/50 bg-emerald-500/10" />
                        <div className="absolute bottom-0 inset-x-0 text-[7px] text-center font-bold text-emerald-300 bg-black/70">
                          Safe Title Zone
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Hover Overlay with Instagram Engagement Simulation */}
                <div className="absolute inset-0 bg-black/80 backdrop-blur-xs opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 flex flex-col justify-between p-2 text-white transition-opacity z-10">
                  <div className="flex items-center justify-between text-[8px] font-bold">
                    <span className="uppercase text-violet-300">{p.format || "POST"}</span>
                    
                  </div>

                  <p className="text-xs font-bold leading-tight line-clamp-2 text-center text-white">
                    {p.title || "Post"}
                  </p>

                  <div className="flex items-center justify-center gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectFromGrid(p); setCenterMode("PLAYER");
                      }}
                      className="h-5 text-[8.5px] px-1.5 py-0 gap-0.5 bg-white/20 hover:bg-white/30 text-white border-0"
                    >
                      <Play className="h-2 w-2" /> View
                    </Button>
                    <span title={creativeGate(p).reason} className="inline-flex">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!creativeGate(p).ok}
                        onClick={(e) => {
                          e.stopPropagation();
                          actions.pickTileUpload(p.id);
                        }}
                        className="h-5 text-[8.5px] px-1.5 py-0 gap-0.5 bg-primary/15 hover:bg-primary/15 text-violet-300 hover:text-white border-primary/30"
                      >
                        <Upload className="h-2 w-2" /> Cut
                      </Button>
                    </span>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Pad remaining slots up to 9 with elegant placeholders */}
          {Array.from({ length: Math.max(0, 9 - displayedGridSlice.length) }).map((_, padIdx) => (
            <div
              key={`empty-${padIdx}`}
              className="relative aspect-square bg-neutral-900/40 border border-neutral-800/40 flex flex-col items-center justify-center text-neutral-400 gap-1"
            >
              <Plus className="h-4 w-4 opacity-30" />
              <span className="text-xs font-mono">Slot #{displayedGridSlice.length + padIdx + 1}</span>
            </div>
          ))}
        </div>

        {/* Instagram Bottom App Navigation Bar */}
        <div className="py-2.5 px-6 border-t border-neutral-800/80 flex items-center justify-between text-neutral-400 bg-neutral-950">
          <Grid className="h-4 w-4 text-white" />
          <Search className="h-4 w-4" />
          <Plus className="h-4 w-4 p-0.5 border border-neutral-400 rounded-md" />
          <Film className="h-4 w-4" />
          <div className="h-4 w-4 rounded-full bg-neutral-700 border border-neutral-500" />
        </div>

        {/* iOS Home Indicator Bar */}
        <div className="pb-2 pt-1 flex justify-center">
          <div className="w-28 h-1 bg-white/40 rounded-full" />
        </div>
      </div>
    </div>
  );
}
