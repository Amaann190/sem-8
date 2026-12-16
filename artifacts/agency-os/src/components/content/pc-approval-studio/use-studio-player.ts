import { useCallback, useEffect, useRef, useState } from "react";

/** Video player + canvas state. Everything resets when the selected post changes. */
export function useStudioPlayer(postId: string | undefined) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackSpeed, setPlaybackSpeedState] = useState<number>(1);
  const [isMuted, setIsMuted] = useState(false);
  const [activeSlide, setActiveSlide] = useState(0);
  const [showSafeZoneOverlay, setShowSafeZoneOverlay] = useState(false);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackSpeedState(1);
    setIsMuted(false);
    setActiveSlide(0);
  }, [postId]);

  const play = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    // play() rejects when the browser blocks autoplay or the source failed to load.
    video.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
  }, []);

  const pause = useCallback(() => {
    videoRef.current?.pause();
    setIsPlaying(false);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) play();
    else pause();
  }, [pause, play]);

  const seek = useCallback(
    (timeSec: number) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(timeSec)) return;
      video.currentTime = timeSec;
      setCurrentTime(timeSec);
      if (video.paused) play();
    },
    [play],
  );

  const setPlaybackSpeed = useCallback((speed: number) => {
    setPlaybackSpeedState(speed);
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  }, []);

  return {
    videoRef,
    isPlaying,
    setIsPlaying,
    currentTime,
    setCurrentTime,
    duration,
    setDuration,
    playbackSpeed,
    setPlaybackSpeed,
    isMuted,
    toggleMute,
    activeSlide,
    setActiveSlide,
    showSafeZoneOverlay,
    setShowSafeZoneOverlay,
    play,
    pause,
    togglePlay,
    seek,
  };
}

export type StudioPlayer = ReturnType<typeof useStudioPlayer>;
