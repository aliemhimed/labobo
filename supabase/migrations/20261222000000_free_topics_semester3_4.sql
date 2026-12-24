-- The first two lectures of each new Semester 3 and 4 bank are free, like every other subject.
-- Without these rows a student without a plan sees no questions at all in these banks.
insert into public.free_topics (tb, topic)
select v.tb, v.topic from (values
  ('gct3_histology', 'Histo Lec 8: The Eye'),
  ('gct3_histology', 'Histo Lec 9: The Ear'),
  ('bs3_anatomy', 'Anatomy Lec 8: Large Intestine'),
  ('bs3_anatomy', 'Anatomy Lec 9: Liver, Pancreas, Biliary Tract and Spleen'),
  ('bs3_physiology', 'Physio Lec 8: Red Blood Cells, Anaemia and Polycythaemia'),
  ('bs3_physiology', 'Physio Lec 9: Leukocytes and Inflammation'),
  ('bs3_imaging', 'Imaging Lec 8: Spleen Imaging'),
  ('bs3_imaging', 'Imaging Lec 9: Peritoneum, Retroperitoneum and Abdominal Vessels'),
  ('clinical_skills_3', 'Recording an ECG'),
  ('clinical_skills_3', 'Chest Drainage'),
  ('clinical_skills_4', 'Female Pelvic Examination'),
  ('clinical_skills_4', 'Bimanual and Speculum Examination')
) as v(tb, topic)
where not exists (select 1 from public.free_topics f where f.tb = v.tb and f.topic = v.topic);
