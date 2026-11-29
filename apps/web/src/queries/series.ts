import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SeriesSubtitlePref } from '@opex/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryKeys';

/** The user's subtitle choice for one series (null: follows their default). */
export function useSeriesSubtitles(showId: number | null | undefined) {
  return useQuery({
    queryKey: qk.seriesSubtitles(showId ?? 0),
    queryFn: async () => (await api.get<{ subtitles: SeriesSubtitlePref | null }>(`/api/shows/${showId}/subtitles`)).subtitles,
    enabled: !!showId,
  });
}

export function useSetSeriesSubtitles(showId: number | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (pref: SeriesSubtitlePref | null) =>
      pref
        ? (await api.put<{ subtitles: SeriesSubtitlePref }>(`/api/shows/${showId}/subtitles`, pref)).subtitles
        : (await api.del<{ subtitles: null }>(`/api/shows/${showId}/subtitles`)).subtitles,
    onSuccess: (pref) => qc.setQueryData(qk.seriesSubtitles(showId ?? 0), pref),
  });
}
