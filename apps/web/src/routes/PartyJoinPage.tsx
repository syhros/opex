/** /party/<code>: a Watch together link. Finds the room, then opens its title in the player, in the room. */
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { Users } from 'lucide-react';
import { useEffect } from 'react';
import type { PartyState } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { Spinner } from '@/components/ui/Button';

export function PartyJoinPage() {
  const { code } = useParams({ strict: false }) as { code: string };
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['party-lookup', code], queryFn: () => api.get<PartyState>(`/api/party/${encodeURIComponent(code)}`), retry: false });
  useEffect(() => {
    if (q.data) void navigate({ to: '/watch/$itemId', params: { itemId: String(q.data.itemId) }, search: { party: q.data.code }, replace: true });
  }, [q.data, navigate]);
  return (
    <div className="page-x flex min-h-[60dvh] flex-col items-center justify-center gap-3 text-center" data-testid="party-join">
      <Users className="size-10 text-fg-2" aria-hidden />
      {q.error ? (
        <>
          <p className="text-lg font-semibold">Couldn’t join the room</p>
          <p className="max-w-sm text-sm text-fg-2">{errorMessage(q.error)}</p>
          <Link to="/" className="text-sm font-medium text-accent-text hover:underline">
            Go home
          </Link>
        </>
      ) : (
        <>
          <p className="text-lg font-semibold">Joining {q.data?.title ?? 'the room'}…</p>
          <Spinner />
        </>
      )}
    </div>
  );
}
