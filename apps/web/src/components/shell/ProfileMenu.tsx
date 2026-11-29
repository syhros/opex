import { useNavigate } from '@tanstack/react-router';
import { LogOut, Settings, Shield, Users } from 'lucide-react';
import { useLogout, useMe } from '@/queries/auth';
import { DropdownContent, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/components/ui/Menu';
import { AvatarButton } from './AppShell';

/** Desktop profile menu (lazy chunk; room for profile switching later). */
export function ProfileMenu() {
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownTrigger asChild>
        <AvatarButton initial={me.data?.username.slice(0, 1)} />
      </DropdownTrigger>
      <DropdownContent>
        <DropdownLabel>{me.data?.username ?? 'Profile'}</DropdownLabel>
        <DropdownItem icon={<Settings />} onSelect={() => void navigate({ to: '/settings' })}>
          Settings
        </DropdownItem>
        <DropdownItem icon={<Users />} onSelect={() => void navigate({ to: '/settings', search: { section: 'friends' } })}>
          Friends
        </DropdownItem>
        {me.data?.isAdmin ? (
          <DropdownItem icon={<Shield />} onSelect={() => void navigate({ to: '/settings', search: { section: 'overview' } })}>
            Server settings
          </DropdownItem>
        ) : null}
        <DropdownSeparator />
        <DropdownItem
          icon={<LogOut />}
          onSelect={() =>
            logout.mutate(undefined, {
              onSettled: () => void navigate({ to: '/login', search: { redirect: undefined } }),
            })
          }
        >
          Sign out
        </DropdownItem>
      </DropdownContent>
    </DropdownMenu>
  );
}
