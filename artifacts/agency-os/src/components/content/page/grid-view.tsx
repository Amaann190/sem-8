import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar, Download, Eye, Image as ImageIcon, LayoutGrid, Play, Plus } from "lucide-react";
import { isMediaImage, isMediaVideo } from "@/components/ui/media-lightbox";
import { cn } from "@/lib/utils";
import {
  PLATFORM_ICON, getPostAttachmentUrl, getStatusConfig, triggerFileDownload, type PostRecord,
  formatDateSafe,
} from "../content-constants";
import { isRevisionPost } from "./filter-posts";
import type { ClientChoice, LightboxState } from "./types";
import { clickable } from "@/lib/a11y";

interface Props {
  posts: PostRecord[];
  clients: ClientChoice[];
  activeClientId: string;
  activeClientName?: string;
  searchQuery: string;
  canManage: boolean;
  onOpen: (post: PostRecord) => void;
  onAdd: () => void;
  onPreview: (state: LightboxState) => void;
}

export function ContentGridView({
  posts: filteredPosts, clients, activeClientId, activeClientName, searchQuery, canManage, onOpen, onAdd, onPreview,
}: Props) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2 p-3 bg-muted/30 border border-border/60 rounded-xl">
        <div className="flex items-center gap-2">
          <LayoutGrid className="h-4 w-4 text-primary" />
          <span className="text-xs font-bold text-foreground">Visual Grid Preview</span>
          <Badge variant="outline" className="text-xs px-2 py-0">
            {filteredPosts.length} {filteredPosts.length === 1 ? "Post" : "Posts"}
          </Badge>
        </div>
        <div className="text-xs text-muted-foreground flex items-center gap-1.5">
          <Eye className="h-3.5 w-3.5 text-primary" />
          <span>Click any tile to inspect artwork in full resolution</span>
        </div>
      </div>

      {filteredPosts.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground bg-card border border-dashed rounded-2xl">
          <ImageIcon className="h-12 w-12 mx-auto mb-3 opacity-30 text-primary" />
          <p className="font-semibold text-base">{searchQuery ? "No matching posts" : "No content scheduled"}</p>
          <p className="text-sm mt-1 text-muted-foreground max-w-sm mx-auto">
            {searchQuery
              ? `No posts match "${searchQuery}"`
              : activeClientId
                ? `No posts with visual assets found for ${activeClientName}. Click "Add Post" to start scheduling.`
                : `Click "Add Post" to schedule and attach artwork to your content calendar.`}
          </p>
          {canManage && (
            <Button onClick={() => onAdd()} size="sm" className="mt-4 gap-1.5 text-xs font-semibold">
              <Plus className="h-3.5 w-3.5" /> Add Post & Upload Artwork
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
          {filteredPosts.map((post) => {
            const sc = getStatusConfig(post.status);
            const pFileUrl = getPostAttachmentUrl(post);
            const hasImage = pFileUrl ? isMediaImage(pFileUrl) : false;
            const hasVideo = pFileUrl ? isMediaVideo(pFileUrl) : false;
            const isRevision = isRevisionPost(post);
            const postClient = clients.find((c) => c.id === post.clientId);

            return (
              <div
                key={post.id}
                {...clickable(() => {
                  if (pFileUrl) {
                    onPreview({
                      open: true,
                      items: [{
                        url: pFileUrl,
                        title: post.title || post.caption || "Content Deliverable",
                        filename: post.title || "artwork",
                      }],
                      title: post.title || post.caption?.slice(0, 30) || "Content Artwork",
                      subtitle: `${postClient?.companyName || "Client"} • ${post.platform || "Instagram"} • ${sc.label}`,
                      post,
                    });
                  } else {
                    onOpen(post);
                  }
                })}
                className="group relative aspect-square rounded-2xl overflow-hidden bg-card border border-border/80 hover:border-primary transition-all duration-200 shadow-2xs hover:shadow-lg cursor-pointer flex flex-col justify-between"
              >
                {/* Media Background */}
                {hasImage ? (
                  <img
                    src={pFileUrl!}
                    alt={post.title || "Artwork"}
                    className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                    loading="lazy"
                  />
                ) : hasVideo ? (
                  <div className="absolute inset-0 bg-slate-950 flex items-center justify-center">
                    <video src={pFileUrl!} className="w-full h-full object-cover" />
                    <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                      <div className="h-10 w-10 rounded-full bg-black/60 backdrop-blur-xs flex items-center justify-center text-white shadow-lg group-hover:scale-110 transition-transform">
                        <Play className="h-5 w-5 fill-white ml-0.5" />
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Non-media fallback card */
                  <div className="absolute inset-0 p-3.5 flex flex-col justify-between bg-gradient-to-br from-primary/5 via-card to-muted/40 select-none">
                    <div className="flex items-center justify-between">
                      <div className="p-1.5 rounded-lg bg-background/80 shadow-2xs border border-border/60">
                        {PLATFORM_ICON[post.platform ?? "INSTAGRAM"]}
                      </div>
                      <span className="text-xs font-bold uppercase text-muted-foreground tracking-wider">
                        {post.contentType || "Post"}
                      </span>
                    </div>
                    <div className="my-auto px-1 text-center">
                      <p className="text-xs font-semibold text-foreground line-clamp-3 leading-snug">
                        {post.title || post.caption || "Draft Idea"}
                      </p>
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center justify-between pt-2 border-t border-border/40">
                      <span>{post.scheduledAt ? formatDateSafe(post.scheduledAt, "dd MMM") : "Draft"}</span>
                      <span className="text-primary font-medium group-hover:underline">Edit ➔</span>
                    </div>
                  </div>
                )}

                {/* Floating Permanent Header Badges */}
                <div className="relative z-10 p-2.5 flex items-center justify-between gap-1 pointer-events-none">
                  <span className="inline-flex items-center gap-1 bg-black/60 backdrop-blur-md text-white px-2 py-0.5 rounded-full text-xs font-semibold border border-white/10 shadow-xs">
                    {PLATFORM_ICON[post.platform ?? "INSTAGRAM"]}
                    <span className="capitalize">{post.contentType || "Post"}</span>
                  </span>

                  {isRevision ? (
                    <Badge className="text-xs px-1.5 py-0 bg-amber-700 text-white font-bold border-0 shadow-sm">
                      Revisions
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className={cn("text-xs px-1.5 py-0 font-bold border-0 shadow-sm backdrop-blur-md", sc.className)}>
                      {sc.label}
                    </Badge>
                  )}
                </div>

                {/* Hover Dark Overlay with Quick Actions & Details */}
                <div className="absolute inset-0 z-20 bg-gradient-to-t from-black/90 via-black/40 to-transparent opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 transition-opacity p-3 flex flex-col justify-between text-white">
                  <div className="flex items-center justify-between gap-1">
                    {postClient && (
                      <span className="text-xs font-semibold bg-black/50 px-2 py-0.5 rounded-md truncate max-w-[120px]">
                        {postClient.companyName}
                      </span>
                    )}
                    {pFileUrl && (
                      <button aria-label="Download artwork"
                        type="button"
                        title="Download artwork"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerFileDownload(pFileUrl, post.title || "artwork");
                        }}
                        className="h-6 w-6 rounded-full bg-white/20 hover:bg-white text-white hover:text-black flex items-center justify-center transition-colors ml-auto"
                      >
                        <Download className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="space-y-1">
                    <p className="font-bold text-xs leading-tight line-clamp-2">
                      {post.title || post.caption?.slice(0, 40) || "Untitled Post"}
                    </p>
                    {post.scheduledAt && (
                      <p className="text-xs text-white/80 flex items-center gap-1">
                        <Calendar className="h-3 w-3 text-primary" />
                        {formatDateSafe(post.scheduledAt, "EEE, dd MMM yyyy")}
                      </p>
                    )}
                    <div className="flex items-center gap-1.5 pt-1">
                      {pFileUrl && (
                        <span className="inline-flex items-center gap-1 text-xs bg-primary/90 text-primary-foreground font-semibold px-2 py-0.5 rounded shadow-xs">
                          <Eye className="h-2.5 w-2.5" /> Full Zoom
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(post);
                        }}
                        className="text-xs text-white/90 underline hover:text-white ml-auto font-medium"
                      >
                        Edit Post
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
