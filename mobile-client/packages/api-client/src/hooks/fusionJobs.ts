import { queryOptions, useQuery } from "@tanstack/react-query";
import { fetchJob } from "../endpoints";
import { pollWhile } from "../polling";
import type { JobDetail } from "../schemas";
import { useApiClient } from "./context";
import { jobKeys } from "./queryKeys";

export function jobErrorsQueryOptions(client: Parameters<typeof fetchJob>[0], id: number, offset = 0, enabled = true) {
  return queryOptions({
    queryKey: jobKeys.errorPage(id, offset, 25),
    queryFn: () => fetchJob(client, id, { errorsLimit: 25, errorsOffset: offset }),
    enabled, staleTime: 0,
    refetchInterval: pollWhile<JobDetail>(job => !job.finished, false),
  });
}

export function useJobErrorsQuery(id: number, offset = 0, enabled = true) {
  return useQuery(jobErrorsQueryOptions(useApiClient(), id, offset, enabled));
}
