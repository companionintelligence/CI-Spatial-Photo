import React, { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { Job, api } from '../api';
import { jobStatusLine } from '../jobStatus';

const active = (job: Job) => job.status === 'queued' || job.status === 'running';

export default function PostcardActivity({ onOpen, seed }: { onOpen: (id: string) => void; seed?: Job }) {
  const [jobs, setJobs] = useState<Job[]>(seed ? [seed] : []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const load = async () => {
      try {
        const response = await api.listJobs(controller.signal);
        if (controller.signal.aborted) return;
        setJobs(response.jobs);
        setError('');
        if (response.jobs.some(active)) timer = window.setTimeout(load, 1500);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load activity.');
      }
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [refresh]);

  return (
    <div className="postcard-activity">
      {error && <p className="postcard-error" role="alert">{error} <button className="postcard-link" onClick={() => setRefresh((n) => n + 1)}>Refresh</button></p>}
      {!jobs.length && !error && <p className="postcard-muted">New scenes will appear here while your Hub works on them.</p>}
      <ul aria-label="Processing jobs">
        {jobs.map((job) => (
          <li key={job.job_id}>
            <Clock3 aria-hidden="true" size={21} />
            <div><strong>{job.engine || 'Scene creation'}</strong><p role={active(job) ? 'status' : undefined}>{job.error || jobStatusLine(job)}</p></div>
            {job.asset_id && <button className="postcard-secondary" onClick={() => onOpen(job.asset_id!)}>Review scene</button>}
            {(active(job) || job.status === 'error' || job.status === 'cancelled') && (
              <button className="postcard-secondary" disabled={busy !== null || !!job.retry_job_id}
                onClick={async () => {
                  setBusy(job.job_id);
                  try {
                    const changed = await api.changeJob(job.job_id, active(job) ? 'cancel' : 'retry');
                    setJobs((previous) => [changed, ...previous.filter((item) => item.job_id !== changed.job_id)]);
                    setRefresh((n) => n + 1);
                  } catch (reason) {
                    setError(reason instanceof Error ? reason.message : 'Could not update the job.');
                  } finally { setBusy(null); }
                }}>{busy === job.job_id ? 'Updating…' : active(job) ? 'Cancel' : job.retry_job_id ? 'Retried' : 'Retry'}</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
