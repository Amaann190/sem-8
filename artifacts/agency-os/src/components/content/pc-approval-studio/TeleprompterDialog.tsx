import { useEffect, useRef, useState } from "react";
import { Film, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useStudio } from "./studio-context";
import { scenesOf } from "./types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Fullscreen on-set teleprompter for the active post's script. */
export function TeleprompterDialog({ open, onOpenChange }: Props) {
  const { activePost } = useStudio();
  const [teleprompterSpeed, setTeleprompterSpeed] = useState(2);
  const [teleprompterFontSize, setTeleprompterFontSize] = useState(32);
  const [teleprompterPlaying, setTeleprompterPlaying] = useState(false);
  const teleprompterScrollRef = useRef<HTMLDivElement | null>(null);
  const scenes = scenesOf(activePost);

  // Autoscroll loop. It only runs while the dialog is open and playing.
  useEffect(() => {
    if (!open || !teleprompterPlaying) return;
    const interval = setInterval(() => {
      if (teleprompterScrollRef.current) teleprompterScrollRef.current.scrollTop += teleprompterSpeed;
    }, 30);
    return () => clearInterval(interval);
  }, [open, teleprompterPlaying, teleprompterSpeed]);

  // Closing the dialog stops the scroll so it does not start by itself next time.
  useEffect(() => {
    if (!open) setTeleprompterPlaying(false);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl max-h-[90dvh] bg-black text-white border-slate-800 flex flex-col p-6">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <Film className="h-5 w-5 text-amber-500" />
            <h3 className="font-bold text-lg text-white font-heading">On-Set Teleprompter</h3>
          </div>

          {/* Controls */}
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 text-xs">
              <span>Speed:</span>
              <input aria-label="Scroll speed"
                type="range"
                min="1"
                max="5"
                value={teleprompterSpeed}
                onChange={(e) => setTeleprompterSpeed(Number(e.target.value))}
                className="w-20"
              />
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span>Size:</span>
              <input aria-label="Font size"
                type="range"
                min="20"
                max="60"
                value={teleprompterFontSize}
                onChange={(e) => setTeleprompterFontSize(Number(e.target.value))}
                className="w-20"
              />
            </div>

            <Button
              size="sm"
              onClick={() => setTeleprompterPlaying(!teleprompterPlaying)}
              className="bg-amber-500 hover:bg-amber-600 text-black font-bold h-8"
            >
              {teleprompterPlaying ? <Pause className="h-4 w-4 mr-1" /> : <Play className="h-4 w-4 mr-1 fill-current" />}
              {teleprompterPlaying ? "Pause" : "Start Scroll"}
            </Button>
          </div>
        </div>

        {/* Teleprompter Scroll Box */}
        <div
          ref={teleprompterScrollRef}
          className="flex-1 overflow-y-auto py-12 px-6 text-center leading-relaxed font-bold tracking-wide select-none"
          style={{ fontSize: `${teleprompterFontSize}px` }}
        >
          {activePost?.conceptHook && (
            <div className="text-amber-400 mb-8 border-b border-amber-500/30 pb-4">
              [HOOK] {activePost.conceptHook}
            </div>
          )}

          {activePost?.scriptBody ? ( <div className="whitespace-pre-wrap">{activePost.scriptBody}</div> ) : scenes.length > 0 ? ( scenes.map((sc, idx) => (
              <div key={sc.id || idx} className="mb-10">
                <div className="text-sm font-mono text-slate-400 mb-2">Scene {sc.sceneNo} ({sc.timecode})</div>
                <div className="text-white mb-2">"{sc.spokenAudio}"</div>
                <div className="text-violet-300 text-lg">[{sc.onScreenText}]</div>
              </div>
            ))
          ) : (
            <div className="text-slate-500">No script content found.</div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
