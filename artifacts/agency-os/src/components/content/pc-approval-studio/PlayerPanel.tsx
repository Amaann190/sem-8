import React from "react";
import { ArrowLeft, ArrowRight, Camera, Download, Eye, FileText, Pause, Play, RefreshCw, Sparkles, Upload, Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { safeHttpUrl } from "@/lib/pdf-utils";
import { cn } from "@/lib/utils";
import { creativeGate } from "../post-moves";
import { useStudio } from "./studio-context";
import { formatClock } from "./studio-logic";
import { commentsOf } from "./types";
import { clickable } from "@/lib/a11y";

/** Centre view 1: live video player with frame pins, carousel viewer, or the empty upload canvas. */
export function PlayerPanel() {
  const {
    activePost, media, player, draft, actions, onOpenEdit, setCenterMode, openScriptTemplate,
    isUploadingMedia, externalAssetUrl, setExternalAssetUrl,
  } = useStudio();
  if (!activePost) return null;
  const { primaryMediaUrl, parsedMedia, isVideo, carouselSlides } = media;
  const {
    videoRef, isPlaying, setIsPlaying, currentTime, setCurrentTime, duration, setDuration, playbackSpeed,
    setPlaybackSpeed, isMuted, toggleMute, activeSlide, setActiveSlide, showSafeZoneOverlay, setShowSafeZoneOverlay,
    togglePlay, seek, pause,
  } = player;
  const { pendingPin } = draft;
  const comments = commentsOf(activePost);
  const creative = creativeGate(activePost);

  // Clicking the frame drops (or moves) the single review pin at the playhead.
  const handleFrameClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const video = videoRef.current;
    if (!video) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
    const timeSec = Math.round(video.currentTime);
    pause();
    draft.dropPin({ x, y, timeSec });
    toast.info(`Pin dropped at ${formatClock(timeSec)}! Add your feedback in the revision box.`);
  };

  return (
    <div className="w-full max-w-2xl flex flex-col items-center">
      {isVideo && primaryMediaUrl ? (
        <div className="w-full flex flex-col items-center">
          {/* Video Player Box with Frame Pinning & Optional Safe Zone Overlay */}
          <div
            onClick={handleFrameClick}
            className="relative bg-black rounded-2xl overflow-hidden shadow-2xl aspect-[9/16] max-h-[480px] w-auto cursor-crosshair group border border-border/40 select-none"
          >
            {parsedMedia.type === "gdrive" || parsedMedia.type === "iframe" ? (
              <iframe
                src={parsedMedia.previewUrl}
                className="h-full w-full object-contain border-0"
                allow="autoplay; encrypted-media; picture-in-picture"
                allowFullScreen
              />
            ) : (
              <video key={activePost.id} ref={videoRef}
                src={parsedMedia.streamUrl || primaryMediaUrl}
                onTimeUpdate={() => {
                  if (videoRef.current) {
                    setCurrentTime(videoRef.current.currentTime);
                    setDuration(videoRef.current.duration || 0);
                  }
                }}
                onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onEnded={() => setIsPlaying(false)}
                className="h-full w-full object-contain"
              />
            )}

            {/* Optional Instagram Reels Safe Zone Overlay */}
            {showSafeZoneOverlay && (
              <div className="absolute inset-0 pointer-events-none z-10 flex flex-col justify-between p-3 select-none">
                <div className="flex items-center justify-between text-xs text-white/60 bg-black/40 px-2 py-0.5 rounded backdrop-blur-xs">
                  <span>Instagram Reels Safe Zone (layout guide)</span>
                  <span>9:16</span>
                </div>

                <div className="flex items-end justify-between">
                  {/* Bottom-left user and caption mock overlay */}
                  <div className="max-w-[70%] space-y-1 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-2 rounded-lg text-white">
                    <div className="flex items-center gap-1.5 text-xs font-bold">
                      <span className="h-5 w-5 rounded-full bg-white/20 flex items-center justify-center text-xs">👤</span>
                      <span>@{activePost.clientName ? activePost.clientName.toLowerCase().replace(/\s+/g, "") : "client"}</span>
                    </div>
                    <p className="text-xs text-white/80 line-clamp-1">{activePost.caption || "Caption text appears in this lower area..."}</p>
                    <div className="text-xs text-white/60 flex items-center gap-1">
                      <span>🎵 Original Audio</span>
                    </div>
                  </div>

                  {/* Right-side button stack overlay */}
                  <div className="flex flex-col items-center gap-2.5 text-white/80 pb-2 pr-1">
                    <div className="flex flex-col items-center text-xs"><span className="text-base">❤️</span><span>Like</span></div>
                    <div className="flex flex-col items-center text-xs"><span className="text-base">💬</span><span>Comment</span></div>
                    <div className="flex flex-col items-center text-xs"><span className="text-base">✈️</span><span>Share</span></div>
                    <div className="flex flex-col items-center text-xs"><span className="text-base">🔖</span><span>Save</span></div>
                    <div className="h-5 w-5 rounded-full border-2 border-white/60 flex items-center justify-center text-[8px] animate-spin">💿</div>
                  </div>
                </div>
              </div>
            )}

            {/* Display Pending Pin if clicked */}
            {pendingPin && (
              <div
                style={{ left: `${pendingPin.x}%`, top: `${pendingPin.y}%` }}
                className="absolute -translate-x-1/2 -translate-y-1/2 bg-rose-600 text-white text-xs font-bold h-6 w-6 rounded-full flex items-center justify-center border-2 border-white shadow-lg animate-bounce pointer-events-none z-20"
              >
                📌
              </div>
            )}

            {/* Display Saved Comment Pins */}
            {comments.map((c, i) => {
              if (typeof c.frameCoordX === "number" && typeof c.frameCoordY === "number") {
                return (
                  <div
                    key={c.id || i}
                    {...clickable((e) => {
                      e.stopPropagation();
                      if (typeof c.timestampSec === "number") seek(c.timestampSec);
                    })}
                    style={{ left: `${c.frameCoordX}%`, top: `${c.frameCoordY}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 bg-amber-700 text-white text-xs font-bold h-5 w-5 rounded-full flex items-center justify-center border border-white shadow-md cursor-pointer hover:scale-125 transition-transform z-20"
                    title={`${c.comment} (@${formatClock(c.timestampSec ?? 0)})`}
                  >
                    {i + 1}
                  </div>
                );
              }
              return null;
            })}

            {/* Bottom Playback Overlay */}
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 flex items-center justify-between text-white text-xs opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity z-20">
              <div className="flex items-center gap-2">
                <button aria-label={isPlaying ? "Pause" : "Play"}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlay();
                  }}
                  className="h-7 w-7 rounded-full bg-white/20 hover:bg-white/40 flex items-center justify-center transition-colors"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current ml-0.5" />}
                </button>
                <span className="font-mono text-xs">{formatClock(currentTime)} / {formatClock(duration)}</span>
              </div>

              <div className="flex items-center gap-2">
                {/* Speed selector */}
                <div className="flex items-center bg-black/40 rounded px-1.5 py-0.5 text-xs font-semibold gap-1">
                  {[1, 1.5, 2].map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setPlaybackSpeed(sp); }}
                      className={cn("px-1 rounded", playbackSpeed === sp ? "bg-primary text-primary-foreground" : "opacity-70 hover:opacity-100")}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>

                <button aria-label={isMuted ? "Unmute" : "Mute"}
                  type="button"
                  onClick={(e) => { e.stopPropagation(); toggleMute(); }}
                >
                  {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>

          {/* Quick Player Bar */}
          <div className="flex items-center justify-between w-full max-w-sm mt-2 px-1 text-xs">
            <Button
              size="sm"
              variant={showSafeZoneOverlay ? "default" : "outline"}
              onClick={() => setShowSafeZoneOverlay(!showSafeZoneOverlay)}
              className="h-7 text-xs gap-1"
            >
              <Eye className="h-3 w-3" /> Safe Zone {showSafeZoneOverlay ? "ON" : "OFF"}
            </Button>

            <Button
              size="sm"
              variant="outline"
              onClick={actions.pickFile}
              disabled={isUploadingMedia || !creative.ok}
              className="h-7 text-xs gap-1"
            >
              <Upload className="h-3 w-3" /> Replace Cut
            </Button>

            {primaryMediaUrl && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => window.open(safeHttpUrl(primaryMediaUrl) ?? "about:blank", "_blank", "noopener,noreferrer")}
                className="h-7 text-xs gap-1 text-muted-foreground hover:text-foreground"
              >
                <Download className="h-3 w-3" /> Download
              </Button>
            )}
          </div>
        </div>
      ) : carouselSlides.length > 0 ? (
        /* Multi-Slide Carousel Viewer */
        <div className="w-full max-w-sm bg-card border rounded-2xl shadow-xl overflow-hidden">
          <div className="p-3 border-b flex items-center justify-between text-xs font-semibold">
            <div className="flex items-center gap-2">
              <div className="h-6 w-6 rounded-full bg-primary/15 flex items-center justify-center text-xs font-bold text-primary">
                {activePost.clientName ? activePost.clientName.slice(0, 2).toUpperCase() : "AO"}
              </div>
              <span>{activePost.clientName || "Agency OS"}</span>
            </div>
            <Badge variant="outline" className="text-xs">
              Slide {activeSlide + 1} of {carouselSlides.length}
            </Badge>
          </div>

          <div className="relative aspect-square bg-slate-950 flex items-center justify-center overflow-hidden">
            <img
              src={carouselSlides[activeSlide]}
              alt={`Slide ${activeSlide + 1}`}
              className="w-full h-full object-cover"
            />
            {carouselSlides.length > 1 && (
              <>
                <button aria-label="Previous slide"
                  type="button"
                  onClick={() => setActiveSlide((prev) => (prev > 0 ? prev - 1 : carouselSlides.length - 1))}
                  className="absolute left-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/90"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <button aria-label="Next slide"
                  type="button"
                  onClick={() => setActiveSlide((prev) => (prev < carouselSlides.length - 1 ? prev + 1 : 0))}
                  className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/90"
                >
                  <ArrowRight className="h-4 w-4" />
                </button>
              </>
            )}
          </div>

          <div className="p-3 space-y-1 text-xs">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-foreground">{activePost.title || "Social Post"}</p>
              <Button
                size="sm"
                variant="ghost"
                onClick={actions.pickFile}
                disabled={!creative.ok}
                className="h-6 text-xs px-1.5 text-primary"
              >
                <Upload className="h-3 w-3 mr-1" /> Replace
              </Button>
            </div>
            <p className="text-muted-foreground whitespace-pre-wrap line-clamp-3">
              {activePost.caption || "No caption added yet."}
            </p>
          </div>
        </div>
      ) : (
        /* Interactive Social Post Mockup Canvas with Active Dropzone (When No Media Yet) */
        <div className="w-full max-w-sm bg-card border rounded-2xl shadow-xl overflow-hidden flex flex-col">
          {/* Mockup Header */}
          <div className="p-3 border-b flex items-center justify-between text-xs bg-muted/20">
            <div className="flex items-center gap-2">
              <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                {activePost.clientName ? activePost.clientName.slice(0, 2).toUpperCase() : "AO"}
              </div>
              <div>
                <span className="font-bold block leading-tight">{activePost.clientName || "Agency OS Client"}</span>
                <span className="text-xs text-muted-foreground">Original audio • Organic Post</span>
              </div>
            </div>
            <Badge variant="outline" className="text-xs font-semibold uppercase">
              {activePost.format || activePost.contentType || "Reel"}
            </Badge>
          </div>

          {/* Active Dropzone in Mockup Media Area */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void actions.uploadForActivePost(file);
            }}
            className="relative aspect-[9/13] bg-slate-950 flex flex-col items-center justify-center p-6 text-center text-white border-y border-border/40 group transition-colors"
          >
            <div className="h-14 w-14 rounded-full bg-primary/15 border border-primary/40 flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
              <Upload className="h-6 w-6 text-primary" />
            </div>
            <h4 className="font-bold text-sm text-slate-100">Upload Creative Asset</h4>
            <p className="text-xs text-slate-400 mt-1 max-w-[220px]">
              Drag & drop video (.mp4, .mov) or graphic (.png, .jpg) directly here
            </p>

            <div className="mt-4 flex flex-col gap-2 w-full max-w-[240px]">
              <Button
                size="sm"
                disabled={isUploadingMedia || !creative.ok}
                onClick={actions.pickFile}
                className="w-full text-xs font-bold bg-primary hover:bg-primary/90 text-primary-foreground shadow-xs h-8"
              >
                {isUploadingMedia ? <RefreshCw className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Upload className="h-3.5 w-3.5 mr-1.5" />}
                {isUploadingMedia ? "Uploading..." : "Browse Local File"}
              </Button>

              {/* External Link Input */}
              <div className="flex items-center gap-1 mt-1">
                <Input aria-label="Or paste Drive / Dropbox URL"
                  placeholder="Or paste Drive / Dropbox URL..."
                  value={externalAssetUrl}
                  onChange={(e) => setExternalAssetUrl(e.target.value)}
                  className="h-7 text-xs bg-slate-900 border-slate-700 text-white placeholder:text-slate-500"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={actions.saveExternalLink}
                  disabled={!externalAssetUrl.trim() || !creative.ok}
                  className="h-7 px-2 text-xs bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700 hover:text-slate-100"
                >
                  Save
                </Button>
              </div>
            </div>
          </div>

          {/* Mockup Caption & Meta Preview */}
          <div className="p-3 bg-card space-y-2 text-xs">
            <div className="flex items-center justify-between text-muted-foreground text-xs pb-1 border-b border-border/40">
              <div className="flex items-center gap-3">
                <span>❤️ 0</span>
                <span>💬 0</span>
                <span>✈️ 0</span>
              </div>
              <span>🔖</span>
            </div>

            <div>
              <p className="font-bold text-foreground text-xs">{activePost.title || "Untitled Concept"}</p>
              {activePost.conceptHook && (
                <p className="text-xs font-semibold text-amber-600 dark:text-amber-400 mt-0.5">
                  🎯 Hook: {activePost.conceptHook}
                </p>
              )}
              <p className="text-muted-foreground text-xs mt-1 whitespace-pre-wrap line-clamp-2">
                {activePost.caption || "No caption added yet. Click Edit Details to add one."}
              </p>
            </div>

            {/* Quick Action Chips beneath Mockup */}
            <div className="flex items-center gap-1.5 pt-1 flex-wrap">
              <Button
                size="sm"
                variant="outline"
                onClick={openScriptTemplate}
                className="h-6 text-xs px-2 gap-1 border-primary/30 text-primary hover:bg-primary/5"
              >
                <Sparkles className="h-3 w-3" /> Hook Template
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setCenterMode("BRIEF")}
                className="h-6 text-xs px-2 gap-1"
              >
                <FileText className="h-3 w-3" /> Script
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setCenterMode("SHOTS")}
                className="h-6 text-xs px-2 gap-1"
              >
                <Camera className="h-3 w-3" /> Shots
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onOpenEdit(activePost)}
                className="h-6 text-xs px-2 text-muted-foreground ml-auto"
              >
                Edit Details ↗
              </Button>
            </div>
          </div>
        </div>
      )}
      {creative.reason && <p className="mt-2 text-xs text-muted-foreground">{creative.reason}</p>}
    </div>
  );
}
