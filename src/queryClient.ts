import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 3000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: 1,
    },
    mutations: {
      retry: 0,
    },
  },
});

export function invalidateStoreQueries() {
  queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  queryClient.invalidateQueries({ queryKey: ['chats'] });
  queryClient.invalidateQueries({ queryKey: ['chat-thread'] });
  queryClient.invalidateQueries({ queryKey: ['archive-stats'] });
  queryClient.invalidateQueries({ queryKey: ['customers'] });
  queryClient.invalidateQueries({ queryKey: ['catalog'] });
  queryClient.invalidateQueries({ queryKey: ['batches'] });
  queryClient.invalidateQueries({ queryKey: ['sorter-arrived'] });
  queryClient.invalidateQueries({ queryKey: ['order-items'] });
  queryClient.invalidateQueries({ queryKey: ['reports'] });
}
