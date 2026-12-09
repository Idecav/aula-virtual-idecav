create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid)
from cron.job
where jobname = 'delete-expired-assignment-files';

select cron.schedule(
  'delete-expired-assignment-files',
  '0 7 * * *',
  $$
    select net.http_post(
      url := 'https://lremoyqiruuucyauvhpz.supabase.co/functions/v1/cleanup-assignment-files',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', 'sb_publishable_UZAjxdhZrDmxjthNNd95Gw_r9rcFce1',
        'x-cleanup-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'assignment_cleanup_secret')
      ),
      body := '{}'::jsonb
    );
  $$
);
