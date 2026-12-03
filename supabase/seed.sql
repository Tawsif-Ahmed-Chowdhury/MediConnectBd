insert into public.medicine_catalog (brand, generic, category, allergy_tag, is_controlled)
values
  ('Tab. Napa Extra 500mg', 'Paracetamol + Caffeine', 'Analgesic/Antipyretic', '', false),
  ('Cap. Seclo 20mg', 'Omeprazole', 'PPI / Gastric', '', false),
  ('Tab. Fexo 120mg', 'Fexofenadine', 'Antihistamine', '', false),
  ('Cap. Moxacil 500mg', 'Amoxicillin (Penicillin Class)', 'Antibiotic', 'Penicillin', false),
  ('Tab. Azithrocin 500mg', 'Azithromycin', 'Macrolide Antibiotic', '', false),
  ('Tab. Morphine Sulfate 15mg', 'Morphine', 'Opioid Narcotic', '', true),
  ('Tab. Diazepam 5mg', 'Diazepam', 'Controlled Benzodiazepine', '', true)
on conflict (brand) do update
set generic = excluded.generic,
    category = excluded.category,
    allergy_tag = excluded.allergy_tag,
    is_controlled = excluded.is_controlled;
