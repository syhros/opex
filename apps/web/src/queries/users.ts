import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminUser, CreateUserInput, UpdateUserInput } from '@opex/shared';
import { api } from '@/lib/api';

const USERS = ['admin', 'users'] as const;

export function useUsers() {
  return useQuery({ queryKey: USERS, queryFn: () => api.get<AdminUser[]>('/api/admin/users') });
}

export function useCreateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateUserInput) => api.post<AdminUser>('/api/admin/users', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS }),
  });
}

export function useUpdateUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: UpdateUserInput }) => api.patch<AdminUser>(`/api/admin/users/${id}`, patch),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS }),
  });
}

export function useDeleteUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del<unknown>(`/api/admin/users/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS }),
  });
}
