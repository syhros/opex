/**
 * Playback decision engine — PURE. No I/O, no clocks, no randomness.
 *
 * (media file streams) × (client capabilities) × (user choice) → Decision.
 * See docs/ARCHITECTURE.md §4 for the rules in prose.
 */
import type { AudioCodec, CapabilityProfile, VideoCodec } from '../capabilities';
import {
  friendlyCodec,
  isImageSubtitle,
  isTextSubtitle,
  normalizeAudioCodec,
  normalizeContainer,
  resolutionLabel,
  type ProbedFile,
  type ProbedStream,
} from '../media';
import { QUALITY_LADDER } from '../quality';

export type PlayMode = 'direct' | 'remux' | 'transcode';

export type ReasonCode =
  | 'container'
  | 'video_codec'
  | 'video_bit_depth'
  | 'video_resolution'
  | 'video_codec_tag'
  | 'video_interlaced'
  | 'bitrate'
  | 'hdr_tonemap'
  | 'dolby_vision'
  | 'audio_codec'
  | 'audio_channels'
  | 'audio_track'
  | 'subtitle_burn'
  | 'subtitle_hls'
  | 'no_keyframe_index'
  | 'no_video';

export interface Reason {
  code: ReasonCode;
  /** Which part of the output it forces. */
  affects: 'container' | 'video' | 'audio' | 'subtitle';
  message: string;
}

export interface HwCapabilities {
  /** Hardware encoders that passed the boot probe. */
  encoders: { h264: boolean; hevc: boolean };
  /** Hardware decoders (NVDEC via -hwaccel cuda). */
  decoders: { h264: boolean; hevc: boolean; av1: boolean; vp9: boolean };
  /** GPU tone mapping (tonemap_cuda) available. */
  toneMap: boolean;
}

export const NO_HW: HwCapabilities = {
  encoders: { h264: false, hevc: false },
  decoders: { h264: false, hevc: false, av1: false, vp9: false },
  toneMap: false,
};

export interface PlaybackRequest {
  /** null = Original (no cap). */
  maxBitrate: number | null;
  /** media_streams.id of the chosen audio track (null/undefined = default). */
  audioStreamId?: number | null;
  /** media_streams.id of the chosen subtitle (null = off). */
  subtitleStreamId?: number | null;
  hw: HwCapabilities;
  /** Admin toggle: allow hardware acceleration. */
  hwEnabled?: boolean;
  /**
   * Admin toggle (default on): convert HDR to SDR for screens that can't show HDR. Off: HDR is
   * sent as it is (washed out on SDR screens), or as plain 8-bit when the stream can't stay HDR.
   * Dolby Vision profile 5 is always converted: it has no picture to fall back on.
   */
  toneMapping?: boolean;
}

export interface VideoPlan {
  action: 'copy' | 'transcode';
  sourceCodec: string;
  codec: VideoCodec | string;
  width: number;
  height: number;
  bitrate: number | null;
  toneMap: boolean;
  hdr: boolean;
  /** Encoder that will run (copy for remux/direct). */
  encoder: 'copy' | 'h264_nvenc' | 'hevc_nvenc' | 'libx264' | 'libx265';
  hwDecode: boolean;
  /** Set codec tag hvc1 when copying HEVC into fMP4 (Safari requirement). */
  tagHvc1: boolean;
  /** Interlaced source: run a deinterlacer before scaling (transcode only). */
  deinterlace?: boolean;
}

export interface AudioPlan {
  action: 'copy' | 'transcode';
  streamId: number;
  streamIndex: number;
  sourceCodec: string;
  codec: AudioCodec | string;
  channels: number;
  bitrate: number | null;
}

export interface SubtitlePlan {
  delivery: 'none' | 'hls' | 'sidecar' | 'burn';
  streamId: number | null;
  codec: string | null;
  /** Embedded stream index for burn-in (-1 for external). */
  streamIndex: number | null;
  external: boolean;
}

export interface Decision {
  mode: PlayMode;
  reasons: Reason[];
  container: 'source' | 'fmp4-hls';
  video: VideoPlan | null;
  audio: AudioPlan | null;
  subtitle: SubtitlePlan;
  /** Total target bitrate for transcodes (video + audio), else source bitrate. */
  targetBitrate: number | null;
  /** Human summary, e.g. "Transcode (HEVC → H.264, NVENC)". */
  summary: string;
}

const AUDIO_TRANSCODE_AAC_STEREO = 192_000;
const AUDIO_TRANSCODE_EAC3_51 = 640_000;
/** Ceiling for "Original" transcodes when the source bitrate is unknown or huge. */
const ORIGINAL_TRANSCODE_CAP = 40_000_000;

function even(n: number): number {
  const r = Math.round(n);
  return r % 2 === 0 ? r : r - 1;
}

export function pickVideoStream(file: ProbedFile): ProbedStream | null {
  return (
    file.streams.find((s) => s.type === 'video' && !s.external && s.isDefault) ??
    file.streams.find((s) => s.type === 'video' && !s.external) ??
    null
  );
}

export function audioStreams(file: ProbedFile): ProbedStream[] {
  return file.streams.filter((s) => s.type === 'audio' && !s.external);
}

export function pickAudioStream(file: ProbedFile, audioStreamId?: number | null): ProbedStream | null {
  const audio = audioStreams(file);
  if (audioStreamId != null) {
    const chosen = audio.find((s) => s.id === audioStreamId);
    if (chosen) return chosen;
  }
  return audio.find((s) => s.isDefault) ?? audio[0] ?? null;
}

function isHdr(v: ProbedStream): boolean {
  return v.hdr != null && v.hdr !== 'sdr';
}

/** Video codec as the profile vocabulary knows it, or null if unknown. */
function profileVideoCodec(codec: string): VideoCodec | null {
  const c = codec.toLowerCase();
  if (c === 'h264' || c === 'hevc' || c === 'av1' || c === 'vp9') return c;
  return null;
}

interface VideoCheck {
  copyable: boolean;
  reasons: Reason[];
  toneMap: boolean;
}

function checkVideo(
  v: ProbedStream,
  profile: CapabilityProfile,
  maxHeightForCopy: number,
  toneMapping = true,
): VideoCheck {
  const reasons: Reason[] = [];
  let toneMap = false;
  const codec = profileVideoCodec(v.codec);
  const name = friendlyCodec(v.codec);

  if (profile.anyFormat) {
    // A native player decodes every codec and bit depth.
  } else if (!codec || !profile.videoCodecs.includes(codec)) {
    reasons.push({
      code: 'video_codec',
      affects: 'video',
      message: `Video codec ${name} isn't supported by this device`,
    });
  } else {
    const depth = v.bitDepth ?? 8;
    if (codec === 'h264' && depth > 8 && !profile.h264TenBit) {
      reasons.push({
        code: 'video_bit_depth',
        affects: 'video',
        message: `${depth}-bit H.264 isn't supported by this device`,
      });
    }
    if (codec === 'hevc' && depth > 8 && !profile.hevcTenBit) {
      reasons.push({
        code: 'video_bit_depth',
        affects: 'video',
        message: `${depth}-bit HEVC isn't supported by this device`,
      });
    }
  }

  const w = v.width ?? 0;
  const h = v.height ?? 0;
  if (w > profile.maxWidth || h > profile.maxHeight) {
    reasons.push({
      code: 'video_resolution',
      affects: 'video',
      message: `Resolution ${w}×${h} exceeds the device limit (${profile.maxWidth}×${profile.maxHeight})`,
    });
  } else if (h > maxHeightForCopy + 8 && w > (maxHeightForCopy * 16) / 9 + 16) {
    reasons.push({
      code: 'video_resolution',
      affects: 'video',
      message: `Resolution ${resolutionLabel(w, h)} (${w}×${h}) is above the ${maxHeightForCopy}p limit for this quality`,
    });
  }

  // Browsers show interlaced video as is: every movement combs. A native player deinterlaces itself.
  if (v.interlaced && !profile.anyFormat) {
    reasons.push({
      code: 'video_interlaced',
      affects: 'video',
      message: 'Interlaced video; deinterlacing so movement doesn’t show combing',
    });
  }

  if (isHdr(v)) {
    if (v.hdr === 'dv' && !profile.dolbyVision && (v.dvBlCompat ?? 0) === 0) {
      // Profile 5 (IPT-PQ-C2) has no HDR10/SDR fallback layer.
      toneMap = true;
      reasons.push({
        code: 'dolby_vision',
        affects: 'video',
        message: 'Dolby Vision profile 5 has no fallback layer; converting to SDR',
      });
    } else if (!profile.hdr && toneMapping) {
      toneMap = true;
      reasons.push({
        code: 'hdr_tonemap',
        affects: 'video',
        message: `${v.hdr === 'hlg' ? 'HLG' : 'HDR'} video on an SDR display; tone mapping to SDR`,
      });
    }
  }

  return { copyable: reasons.length === 0, reasons, toneMap };
}

/** Decide the output audio when the source track can't be copied. */
function audioTranscodeTarget(
  src: ProbedStream,
  profile: CapabilityProfile,
): { codec: AudioCodec; channels: number; bitrate: number } {
  const srcCh = src.channels ?? 2;
  if (srcCh > 2 && profile.hlsAudioCodecs.includes('eac3') && profile.maxAudioChannels >= 6) {
    return { codec: 'eac3', channels: 6, bitrate: AUDIO_TRANSCODE_EAC3_51 };
  }
  return { codec: 'aac', channels: 2, bitrate: AUDIO_TRANSCODE_AAC_STEREO };
}

export function decidePlayback(
  file: ProbedFile,
  profile: CapabilityProfile,
  req: PlaybackRequest,
): Decision {
  const reasons: Reason[] = [];
  const hwEnabled = req.hwEnabled !== false;
  const video = pickVideoStream(file);
  const audio = pickAudioStream(file, req.audioStreamId);
  const container = normalizeContainer(file.container, file.streams);
  const sourceBitrate = file.bitrate ?? null;

  // ── Subtitle ──────────────────────────────────────────────────────────
  const subStream =
    req.subtitleStreamId != null
      ? (file.streams.find((s) => s.type === 'subtitle' && s.id === req.subtitleStreamId) ?? null)
      : null;
  let subtitle: SubtitlePlan = {
    delivery: 'none',
    streamId: null,
    codec: null,
    streamIndex: null,
    external: false,
  };
  let burn = false;
  /** An image subtitle the client draws itself — but only from the source file (direct play). */
  let clientImageSub = false;
  const burnSubtitle = (st: ProbedStream) => {
    burn = true;
    subtitle = {
      delivery: 'burn',
      streamId: st.id,
      codec: st.codec,
      streamIndex: st.index,
      external: st.external,
    };
    reasons.push({
      code: 'subtitle_burn',
      affects: 'subtitle',
      message: `Burning in ${friendlyCodec(st.codec)} subtitles (image-based, can't be shown as text)`,
    });
  };
  if (subStream) {
    if (isImageSubtitle(subStream.codec)) {
      if (profile.imageSubtitles) clientImageSub = true;
      else burnSubtitle(subStream);
    } else if (isTextSubtitle(subStream.codec)) {
      subtitle = {
        delivery: 'hls', // may become 'sidecar' for direct play below
        streamId: subStream.id,
        codec: subStream.codec,
        streamIndex: subStream.index,
        external: subStream.external,
      };
    }
  }

  // ── Quality cap ───────────────────────────────────────────────────────
  const step = req.maxBitrate != null
    ? (QUALITY_LADDER.find((q) => q.bitrate <= req.maxBitrate!) ?? QUALITY_LADDER[QUALITY_LADDER.length - 1]!)
    : null;
  const bitrateOk = req.maxBitrate == null || sourceBitrate == null || sourceBitrate <= req.maxBitrate;
  const copyHeightCap = step ? step.maxHeightHevc : Number.POSITIVE_INFINITY;

  if (!video) {
    return {
      mode: 'transcode',
      reasons: [{ code: 'no_video', affects: 'video', message: 'No video stream found' }],
      container: 'fmp4-hls',
      video: null,
      audio: audio
        ? {
            action: 'transcode',
            streamId: audio.id,
            streamIndex: audio.index,
            sourceCodec: audio.codec,
            codec: 'aac',
            channels: 2,
            bitrate: AUDIO_TRANSCODE_AAC_STEREO,
          }
        : null,
      subtitle,
      targetBitrate: AUDIO_TRANSCODE_AAC_STEREO,
      summary: 'Transcode (audio only)',
    };
  }

  // ── Video ─────────────────────────────────────────────────────────────
  const toneMapping = req.toneMapping !== false;
  const vCheck = checkVideo(video, profile, copyHeightCap, toneMapping);
  const videoReasons = [...vCheck.reasons];
  if (!bitrateOk) {
    videoReasons.push({
      code: 'bitrate',
      affects: 'video',
      message: `Source bitrate ${(sourceBitrate! / 1e6).toFixed(1)} Mbps exceeds the ${(req.maxBitrate! / 1e6).toFixed(0)} Mbps quality limit`,
    });
  }
  let videoCopyable = vCheck.copyable && bitrateOk && !burn;

  // ── Audio ─────────────────────────────────────────────────────────────
  const audioReasons: Reason[] = [];
  let audioDirectOk = true;
  let audioHlsCopyOk = true;
  if (audio) {
    const ac = normalizeAudioCodec(audio.codec, audio.profile) as AudioCodec;
    const ch = audio.channels ?? 2;
    const name = friendlyCodec(audio.codec, audio.profile);
    if (!profile.anyFormat && !profile.audioCodecs.includes(ac)) audioDirectOk = false;
    if (!profile.hlsAudioCodecs.includes(ac)) {
      audioHlsCopyOk = false;
      audioReasons.push({
        code: 'audio_codec',
        affects: 'audio',
        message: `Audio codec ${name} isn't supported by this device`,
      });
    }
    if (ch > profile.maxAudioChannels) {
      audioDirectOk = false;
      audioHlsCopyOk = false;
      audioReasons.push({
        code: 'audio_channels',
        affects: 'audio',
        message: `${ch}-channel audio exceeds the device's ${profile.maxAudioChannels}-channel limit`,
      });
    }
  }

  // ── Direct play? ──────────────────────────────────────────────────────
  const containerOk = profile.anyFormat || (profile.directContainers as string[]).includes(container);
  const defaultAudio = pickAudioStream(file, null);
  const audioIsDefault = profile.selectsTracks || !audio || !defaultAudio || audio.id === defaultAudio.id;
  const hevcTagOk =
    profile.anyFormat ||
    !(video.codec === 'hevc' && (container === 'mp4' || container === 'mov')) ||
    (video.codecTag ?? '').toLowerCase() !== 'hev1' ||
    !profile.hlsNative;
  const subsOkForDirect = subtitle.delivery === 'none' || !profile.subtitlesRequireHls;

  if (videoCopyable && audioDirectOk && containerOk && audioIsDefault && hevcTagOk && subsOkForDirect) {
    if (subtitle.delivery === 'hls') subtitle = { ...subtitle, delivery: 'sidecar' };
    if (clientImageSub && subStream) {
      // The client reads the image subtitle from the source file (or its external file) itself.
      subtitle = {
        delivery: 'sidecar',
        streamId: subStream.id,
        codec: subStream.codec,
        streamIndex: subStream.index,
        external: subStream.external,
      };
    }
    return {
      mode: 'direct',
      reasons: [],
      container: 'source',
      video: copyPlan(video, false),
      audio: audio ? copyAudio(audio) : null,
      subtitle,
      targetBitrate: sourceBitrate,
      summary: 'Direct play',
    };
  }

  // Not direct play: an image subtitle can't travel in HLS, so it is burned in after all.
  if (clientImageSub && subStream) {
    burnSubtitle(subStream);
    videoCopyable = false;
  }

  // Explain why direct play wasn't possible (only if we end up remuxing).
  const remuxReasons: Reason[] = [];
  if (!containerOk) {
    remuxReasons.push({
      code: 'container',
      affects: 'container',
      message: `Container ${container.toUpperCase()} can't be played directly; repackaging as HLS`,
    });
  }
  if (!audioIsDefault) {
    remuxReasons.push({
      code: 'audio_track',
      affects: 'audio',
      message: 'A non-default audio track was selected; repackaging as HLS',
    });
  }
  if (!hevcTagOk) {
    remuxReasons.push({
      code: 'video_codec_tag',
      affects: 'video',
      message: 'HEVC is tagged hev1; Safari needs hvc1, repackaging',
    });
  }
  if (!subsOkForDirect) {
    remuxReasons.push({
      code: 'subtitle_hls',
      affects: 'subtitle',
      message: 'Subtitles must come through HLS to show in iOS fullscreen',
    });
  }

  // ── Remux (copy video into fMP4 HLS)? ─────────────────────────────────
  const hlsPossible = profile.hlsNative || profile.mse;
  if (videoCopyable && hlsPossible && file.hasKeyframeIndex) {
    const audioPlan = audio
      ? audioHlsCopyOk
        ? copyAudio(audio)
        : transcodeAudio(audio, profile)
      : null;
    if (audio && audioHlsCopyOk && !audioDirectOk && remuxReasons.length === 0) {
      remuxReasons.push({
        code: 'audio_codec',
        affects: 'audio',
        message: `Audio codec ${friendlyCodec(audio.codec, audio.profile)} isn't supported for direct play`,
      });
    }
    const all = [...reasons, ...remuxReasons, ...audioReasons];
    return {
      mode: 'remux',
      reasons: all,
      container: 'fmp4-hls',
      video: copyPlan(video, true),
      audio: audioPlan,
      subtitle,
      targetBitrate: sourceBitrate,
      summary:
        audioPlan?.action === 'transcode'
          ? `Direct stream (video copy, audio ${friendlyCodec(audioPlan.sourceCodec)} → ${friendlyCodec(audioPlan.codec)})`
          : 'Direct stream (repackaged as HLS)',
    };
  }

  // ── Transcode ─────────────────────────────────────────────────────────
  if (videoCopyable && !file.hasKeyframeIndex) {
    videoReasons.push({
      code: 'no_keyframe_index',
      affects: 'video',
      message: 'No keyframe index for this file, so it can’t be repackaged; transcoding',
    });
  }

  const sourceHeight = video.height ?? 1080;
  const sourceWidth = video.width ?? 1920;
  const hevcOut =
    profile.videoCodecs.includes('hevc') &&
    req.maxBitrate != null &&
    step != null &&
    step.maxHeightHevc > 1080 &&
    sourceHeight > 1080;
  const outCodec: VideoCodec = hevcOut ? 'hevc' : 'h264';
  const capH = Math.min(
    step ? (hevcOut ? step.maxHeightHevc : step.maxHeight) : hevcOut ? 2160 : 1080,
    profile.maxHeight,
  );
  const capW = Math.min((capH * 16) / 9, profile.maxWidth);
  const scale = Math.min(1, capW / sourceWidth, capH / sourceHeight);
  const outW = even(sourceWidth * scale);
  const outH = even(sourceHeight * scale);

  const audioPlan = audio
    ? audioHlsCopyOk
      ? copyAudio(audio)
      : transcodeAudio(audio, profile)
    : null;
  const audioBits = audioPlan?.action === 'transcode' ? (audioPlan.bitrate ?? 0) : (audio?.bitrate ?? 256_000);
  const total =
    req.maxBitrate ?? Math.min(sourceBitrate ?? ORIGINAL_TRANSCODE_CAP, ORIGINAL_TRANSCODE_CAP);
  const videoBitrate = Math.max(500_000, total - audioBits);

  // A transcode keeps HDR only as 10-bit HEVC (8-bit PQ bands badly), and not when subtitles
  // are burned in (their SDR white would be drawn at full HDR brightness).
  const burning = subtitle.delivery === 'burn';
  const cantStayHdr = outCodec === 'h264' || !profile.hevcTenBit || burning;
  const toneMap = isHdr(video) && (vCheck.toneMap || (toneMapping && (!profile.hdr || cantStayHdr)));
  if (toneMap && !videoReasons.some((r) => r.code === 'hdr_tonemap' || r.code === 'dolby_vision')) {
    videoReasons.push({
      code: 'hdr_tonemap',
      affects: 'video',
      message:
        outCodec === 'h264'
          ? 'Transcoding HDR to H.264; tone mapping to SDR'
          : burning
            ? 'Burning in subtitles; tone mapping HDR to SDR'
            : '10-bit HEVC isn’t supported by this device; tone mapping to SDR',
    });
  }
  // Tone mapping off and the stream can't stay HDR: plain 8-bit, colours as they are.
  const keepHdr = isHdr(video) && !toneMap && !cantStayHdr && (profile.hdr || !toneMapping);
  const srcCodec = profileVideoCodec(video.codec);
  const hwEncode = hwEnabled && (outCodec === 'hevc' ? req.hw.encoders.hevc : req.hw.encoders.h264);
  const hwDecode =
    hwEnabled &&
    hwEncode &&
    srcCodec != null &&
    req.hw.decoders[srcCodec] === true &&
    !(video.codec === 'h264' && (video.bitDepth ?? 8) > 8) &&
    (!toneMap || req.hw.toneMap);
  const encoder: VideoPlan['encoder'] = hwEncode
    ? outCodec === 'hevc'
      ? 'hevc_nvenc'
      : 'h264_nvenc'
    : outCodec === 'hevc'
      ? 'libx265'
      : 'libx264';

  const all = [...reasons, ...videoReasons, ...audioReasons];
  return {
    mode: 'transcode',
    reasons: all,
    container: 'fmp4-hls',
    video: {
      action: 'transcode',
      sourceCodec: video.codec,
      codec: outCodec,
      width: outW,
      height: outH,
      bitrate: videoBitrate,
      toneMap,
      hdr: keepHdr,
      encoder,
      hwDecode,
      tagHvc1: outCodec === 'hevc',
      deinterlace: !!video.interlaced && !profile.anyFormat,
    },
    audio: audioPlan,
    subtitle,
    targetBitrate: videoBitrate + (audioPlan?.bitrate ?? 0),
    summary: `Transcode (${friendlyCodec(video.codec)} → ${friendlyCodec(outCodec)}${keepHdr ? ' 10-bit HDR' : ''}, ${hwEncode ? 'NVENC' : 'CPU'})`,
  };
}

function copyPlan(v: ProbedStream, intoFmp4: boolean): VideoPlan {
  return {
    action: 'copy',
    sourceCodec: v.codec,
    codec: v.codec,
    width: v.width ?? 0,
    height: v.height ?? 0,
    bitrate: v.bitrate ?? null,
    toneMap: false,
    hdr: isHdr(v),
    encoder: 'copy',
    hwDecode: false,
    tagHvc1: intoFmp4 && v.codec === 'hevc',
  };
}

function copyAudio(a: ProbedStream): AudioPlan {
  return {
    action: 'copy',
    streamId: a.id,
    streamIndex: a.index,
    sourceCodec: a.codec,
    codec: normalizeAudioCodec(a.codec, a.profile),
    channels: a.channels ?? 2,
    bitrate: a.bitrate ?? null,
  };
}

function transcodeAudio(a: ProbedStream, profile: CapabilityProfile): AudioPlan {
  const t = audioTranscodeTarget(a, profile);
  return {
    action: 'transcode',
    streamId: a.id,
    streamIndex: a.index,
    sourceCodec: a.codec,
    codec: t.codec,
    channels: t.channels,
    bitrate: t.bitrate,
  };
}
