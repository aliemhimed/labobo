-- Semester 3 completes: GCT III Histology, Body Systems III (Anatomy,
-- Physiology, Medical Imaging) and Clinical & Professional Skills III.
-- Semester 4 gains Clinical & Professional Skills IV.
-- Same shape as the banks they copy (identity id, ord, topic, q, options,
-- answer, explanation, image, images, option_notes and the option/answer
-- checks). Read access follows the timed lock every other bank uses: open
-- before the lock date, afterwards only topics listed in free_topics (paid
-- access goes through the Netlify functions with the service key).

create table public.gct3_histology    (like public.gct2_histology    including all);
create table public.bs3_anatomy       (like public.bs2_anatomy       including all);
create table public.bs3_physiology    (like public.bs2_physiology    including all);
create table public.bs3_imaging       (like public.bs2_imaging       including all);
create table public.clinical_skills_3 (like public.clinical_skills_2 including all);
create table public.clinical_skills_4 (like public.clinical_skills_2 including all);

do $$
declare
  t text;
begin
  foreach t in array array['gct3_histology', 'bs3_anatomy', 'bs3_physiology', 'bs3_imaging']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I for select using ('
      || '(now() < ''2026-11-14 19:59:00+00''::timestamptz) or exists ('
      || 'select 1 from public.free_topics f where f.tb = %L and f.topic = %I.topic))',
      t || '_public_read', t, t, t
    );
    execute format('grant select on public.%I to anon, authenticated', t);
  end loop;

  -- Clinical skills banks match free_topics against display_topic when set.
  foreach t in array array['clinical_skills_3', 'clinical_skills_4']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I for select using ('
      || '(now() < ''2026-11-14 19:59:00+00''::timestamptz) or exists ('
      || 'select 1 from public.free_topics f where f.tb = %L and '
      || 'f.topic = coalesce(nullif(%I.display_topic, ''''), %I.topic)))',
      t || '_public_read', t, t, t, t
    );
    execute format('grant select on public.%I to anon, authenticated', t);
  end loop;
end $$;
