import { parseDirectMediaUrl } from '../../shared/directMedia';
import type { MusicProvider, ResolveResult } from './types';

export const directMediaProvider: MusicProvider = {
  id: 'direct',

  canHandle(input: string): boolean {
    return Boolean(parseDirectMediaUrl(input));
  },

  async resolve(input: string): Promise<ResolveResult> {
    const parsed = parseDirectMediaUrl(input);
    if (!parsed) {
      throw new Error(
        'Invalid direct media link. Paste a public HTTPS/HTTP link ending in .mp4, .webm, .mov, .mp3, or another supported media format.'
      );
    }

    return {
      provider: 'direct',
      tracks: [
        {
          youtubeId: parsed.mediaId,
          title: parsed.title,
          artist: parsed.artist,
          durationSec: 0,
          thumbnailUrl: '',
          source: 'direct',
          sourceUrl: parsed.canonicalUrl,
          mediaKind: parsed.mediaKind,
        },
      ],
    };
  },
};
