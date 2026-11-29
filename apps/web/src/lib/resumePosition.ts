/** Which playback position to report for resume. */
export interface VideoLike {
  readyState: number;
  currentSrc: string;
  currentTime: number;
  ended: boolean;
}

/**
 * The element's own time while it still holds this session's media, else the last good
 * position. Leaving the player tears the video down (src removed → currentTime 0) before
 * the final report runs, and a quality/audio/subtitle switch has already loaded the new
 * source; reading currentTime then saved 0 over the real position, so nothing ever
 * reached Continue Watching.
 */
export function reportablePosition(video: VideoLike, lastGood: number, durationS: number, stopped: boolean): number {
  if (stopped && video.ended) return durationS;
  const attached = video.readyState > 0 && video.currentSrc !== '' && Number.isFinite(video.currentTime);
  return attached ? video.currentTime : lastGood;
}
