import { useRouter } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useScopedNavigate } from '@/components/ScopedLink';

/**
 * Phones and tablets have no top bar, so detail pages get a floating back button (the
 * desktop top nav covers it from 1024px). Goes back within opex, else home.
 */
export function BackButton() {
  const router = useRouter();
  const navigate = useScopedNavigate();
  return (
    <button
      type="button"
      data-testid="back-button"
      aria-label="Back"
      title="Back"
      onClick={() => {
        if (router.history.canGoBack()) router.history.back();
        else void navigate({ to: '/' });
      }}
      className="glass fixed top-[max(0.75rem,var(--safe-top))] left-[max(0.75rem,var(--safe-left))] z-30 grid size-10 place-items-center rounded-pill border border-line-2 text-fg-0 shadow-pop lg:hidden"
    >
      <ChevronLeft className="size-5" aria-hidden />
    </button>
  );
}
