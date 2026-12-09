export interface ResolutionPreset {
  readonly width: number;
  readonly height: number;
  readonly description: string;
}

export const RESOLUTIONS = {
  '360p': { width: 640, height: 360, description: 'Low (16:9)' },
  '480p': { width: 854, height: 480, description: 'SD (16:9)' },
  '720p': { width: 1280, height: 720, description: 'HD (16:9)' },
  '1080p': { width: 1920, height: 1080, description: 'Full HD (16:9)' },
  '1440p': { width: 2560, height: 1440, description: 'QHD (16:9)' },
  '4k': { width: 3840, height: 2160, description: 'UHD 4K (16:9)' },
  '5k': { width: 5120, height: 2880, description: '5K (16:9)' },
  '8k': { width: 7680, height: 4320, description: 'UHD 8K (16:9)' },
  'instagram': { width: 1080, height: 1080, description: 'Instagram square (1:1)' },
  'instagram-portrait': { width: 1080, height: 1350, description: 'Instagram portrait (4:5)' },
  'instagram-story': { width: 1080, height: 1920, description: 'Instagram Story / Reel (9:16)' },
  'tiktok': { width: 1080, height: 1920, description: 'TikTok (9:16)' },
  'youtube': { width: 1920, height: 1080, description: 'YouTube (16:9)' },
  'youtube-shorts': { width: 1080, height: 1920, description: 'YouTube Shorts (9:16)' },
} as const satisfies Record<string, ResolutionPreset>;

export type ResolutionName = keyof typeof RESOLUTIONS;

export const RESOLUTION_NAMES = Object.keys(RESOLUTIONS) as ResolutionName[];

export function resolveResolution(name: string): ResolutionPreset {
  const key = name.trim().toLowerCase();
  if (Object.hasOwn(RESOLUTIONS, key)) {
    return RESOLUTIONS[key as ResolutionName];
  }
  throw new Error(
    `Unknown resolution "${name}". Supported resolutions: ${RESOLUTION_NAMES.join(', ')}.`,
  );
}
