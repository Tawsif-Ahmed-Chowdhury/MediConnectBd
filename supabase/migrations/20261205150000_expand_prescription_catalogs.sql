alter table public.prescriptions
  add column tests jsonb not null default '[]'::jsonb;

alter table public.prescriptions
  drop constraint if exists prescriptions_medicines_check;

alter table public.prescriptions
  add constraint prescriptions_medicines_or_tests_check
  check (
    jsonb_typeof(medicines) = 'array'
    and jsonb_typeof(tests) = 'array'
    and (jsonb_array_length(medicines) > 0 or jsonb_array_length(tests) > 0)
  );

create table public.diagnostic_test_catalog (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  category text not null default '',
  preparation text not null default ''
);

alter table public.diagnostic_test_catalog enable row level security;

create policy "Diagnostic test catalog readable"
  on public.diagnostic_test_catalog for select to authenticated
  using (true);

grant select on public.diagnostic_test_catalog to authenticated;

insert into public.medicine_catalog (brand, generic, category, allergy_tag, is_controlled)
values
  ('Paracetamol', 'Paracetamol', 'Analgesic / antipyretic', '', false),
  ('Ibuprofen', 'Ibuprofen', 'Analgesic / anti-inflammatory', '', false),
  ('Diclofenac', 'Diclofenac', 'Analgesic / anti-inflammatory', '', false),
  ('Naproxen', 'Naproxen', 'Analgesic / anti-inflammatory', '', false),
  ('Celecoxib', 'Celecoxib', 'Analgesic / anti-inflammatory', '', false),
  ('Amoxicillin', 'Amoxicillin', 'Antibiotic', 'Penicillin', false),
  ('Amoxicillin + Clavulanic Acid', 'Amoxicillin + Clavulanic Acid', 'Antibiotic', 'Penicillin', false),
  ('Azithromycin', 'Azithromycin', 'Antibiotic', '', false),
  ('Doxycycline', 'Doxycycline', 'Antibiotic', '', false),
  ('Cephalexin', 'Cephalexin', 'Antibiotic', '', false),
  ('Cefixime', 'Cefixime', 'Antibiotic', '', false),
  ('Cefuroxime', 'Cefuroxime', 'Antibiotic', '', false),
  ('Ceftriaxone', 'Ceftriaxone', 'Antibiotic', '', false),
  ('Ciprofloxacin', 'Ciprofloxacin', 'Antibiotic', '', false),
  ('Levofloxacin', 'Levofloxacin', 'Antibiotic', '', false),
  ('Metronidazole', 'Metronidazole', 'Antibiotic / antiprotozoal', '', false),
  ('Nitrofurantoin', 'Nitrofurantoin', 'Antibiotic', '', false),
  ('Co-trimoxazole', 'Sulfamethoxazole + Trimethoprim', 'Antibiotic', 'Sulfonamide', false),
  ('Flucloxacillin', 'Flucloxacillin', 'Antibiotic', 'Penicillin', false),
  ('Fluconazole', 'Fluconazole', 'Antifungal', '', false),
  ('Clotrimazole', 'Clotrimazole', 'Antifungal', '', false),
  ('Terbinafine', 'Terbinafine', 'Antifungal', '', false),
  ('Acyclovir', 'Acyclovir', 'Antiviral', '', false),
  ('Albendazole', 'Albendazole', 'Antiparasitic', '', false),
  ('Omeprazole', 'Omeprazole', 'Gastrointestinal', '', false),
  ('Esomeprazole', 'Esomeprazole', 'Gastrointestinal', '', false),
  ('Pantoprazole', 'Pantoprazole', 'Gastrointestinal', '', false),
  ('Famotidine', 'Famotidine', 'Gastrointestinal', '', false),
  ('Ondansetron', 'Ondansetron', 'Gastrointestinal', '', false),
  ('Domperidone', 'Domperidone', 'Gastrointestinal', '', false),
  ('Lactulose', 'Lactulose', 'Gastrointestinal', '', false),
  ('Oral Rehydration Salts', 'Oral Rehydration Salts', 'Gastrointestinal', '', false),
  ('Psyllium Husk', 'Psyllium Husk', 'Gastrointestinal', '', false),
  ('Cetirizine', 'Cetirizine', 'Antihistamine', '', false),
  ('Fexofenadine', 'Fexofenadine', 'Antihistamine', '', false),
  ('Loratadine', 'Loratadine', 'Antihistamine', '', false),
  ('Levocetirizine', 'Levocetirizine', 'Antihistamine', '', false),
  ('Salbutamol', 'Salbutamol', 'Respiratory', '', false),
  ('Budesonide', 'Budesonide', 'Respiratory', '', false),
  ('Montelukast', 'Montelukast', 'Respiratory', '', false),
  ('Ipratropium', 'Ipratropium', 'Respiratory', '', false),
  ('Amlodipine', 'Amlodipine', 'Cardiovascular', '', false),
  ('Losartan', 'Losartan', 'Cardiovascular', '', false),
  ('Telmisartan', 'Telmisartan', 'Cardiovascular', '', false),
  ('Enalapril', 'Enalapril', 'Cardiovascular', '', false),
  ('Metoprolol', 'Metoprolol', 'Cardiovascular', '', false),
  ('Bisoprolol', 'Bisoprolol', 'Cardiovascular', '', false),
  ('Hydrochlorothiazide', 'Hydrochlorothiazide', 'Cardiovascular', '', false),
  ('Furosemide', 'Furosemide', 'Cardiovascular', '', false),
  ('Spironolactone', 'Spironolactone', 'Cardiovascular', '', false),
  ('Atorvastatin', 'Atorvastatin', 'Cardiovascular', '', false),
  ('Rosuvastatin', 'Rosuvastatin', 'Cardiovascular', '', false),
  ('Metformin', 'Metformin', 'Diabetes', '', false),
  ('Gliclazide', 'Gliclazide', 'Diabetes', '', false),
  ('Sitagliptin', 'Sitagliptin', 'Diabetes', '', false),
  ('Human Insulin', 'Human Insulin', 'Diabetes', '', false),
  ('Insulin Glargine', 'Insulin Glargine', 'Diabetes', '', false),
  ('Levothyroxine', 'Levothyroxine', 'Endocrine', '', false),
  ('Sertraline', 'Sertraline', 'Mental health', '', false),
  ('Fluoxetine', 'Fluoxetine', 'Mental health', '', false),
  ('Ferrous Sulfate', 'Ferrous Sulfate', 'Supplement', '', false),
  ('Folic Acid', 'Folic Acid', 'Supplement', '', false),
  ('Iron + Folic Acid', 'Iron + Folic Acid', 'Supplement', '', false),
  ('Calcium + Vitamin D3', 'Calcium + Cholecalciferol', 'Supplement', '', false),
  ('Cholecalciferol (Vitamin D3)', 'Cholecalciferol', 'Supplement', '', false),
  ('Cyanocobalamin (Vitamin B12)', 'Cyanocobalamin', 'Supplement', '', false),
  ('Zinc Sulfate', 'Zinc Sulfate', 'Supplement', '', false),
  ('Mupirocin', 'Mupirocin', 'Dermatology', '', false),
  ('Hydrocortisone Topical', 'Hydrocortisone', 'Dermatology', '', false)
on conflict (brand) do update
set generic = excluded.generic,
    category = excluded.category,
    allergy_tag = excluded.allergy_tag,
    is_controlled = excluded.is_controlled;

insert into public.diagnostic_test_catalog (name, category, preparation)
values
  ('Complete Blood Count (CBC)', 'Hematology', ''),
  ('Erythrocyte Sedimentation Rate (ESR)', 'Hematology', ''),
  ('C-Reactive Protein (CRP)', 'Hematology', ''),
  ('Blood Group and Rh Factor', 'Hematology', ''),
  ('Fasting Blood Glucose', 'Diabetes', 'Fasting as directed by the laboratory.'),
  ('Random Blood Glucose', 'Diabetes', ''),
  ('2-Hour Postprandial Blood Glucose', 'Diabetes', 'Collect 2 hours after a meal as directed.'),
  ('Oral Glucose Tolerance Test (OGTT)', 'Diabetes', 'Follow the laboratory preparation instructions.'),
  ('HbA1c', 'Diabetes', ''),
  ('Fasting Lipid Profile', 'Cardiovascular', 'Fasting may be required; follow laboratory instructions.'),
  ('Serum Creatinine and eGFR', 'Kidney function', ''),
  ('Blood Urea', 'Kidney function', ''),
  ('Serum Electrolytes', 'Kidney function', ''),
  ('Liver Function Tests (LFT)', 'Liver function', ''),
  ('Alanine Aminotransferase (ALT)', 'Liver function', ''),
  ('Aspartate Aminotransferase (AST)', 'Liver function', ''),
  ('Serum Bilirubin', 'Liver function', ''),
  ('Urine R/E', 'Urine', ''),
  ('Urine Culture and Sensitivity', 'Urine', 'Use a clean-catch sample as instructed by the laboratory.'),
  ('Stool R/E', 'Stool', ''),
  ('Stool Occult Blood', 'Stool', ''),
  ('Urine Pregnancy Test', 'Reproductive health', ''),
  ('Thyroid Stimulating Hormone (TSH)', 'Endocrinology', ''),
  ('Free T4 (FT4)', 'Endocrinology', ''),
  ('Free T3 (FT3)', 'Endocrinology', ''),
  ('25-OH Vitamin D', 'Endocrinology', ''),
  ('Vitamin B12', 'Endocrinology', ''),
  ('Serum Ferritin', 'Hematology', ''),
  ('Electrocardiogram (ECG)', 'Cardiology', ''),
  ('Echocardiogram', 'Cardiology', ''),
  ('Chest X-ray (PA view)', 'Radiology', ''),
  ('Ultrasound of Whole Abdomen', 'Radiology', ''),
  ('Pelvic Ultrasound', 'Radiology', ''),
  ('Obstetric Ultrasound', 'Radiology', ''),
  ('X-ray of the Affected Area', 'Radiology', 'Specify body part and view in the order instructions.'),
  ('CT Scan of the Head', 'Radiology', ''),
  ('MRI of the Brain', 'Radiology', ''),
  ('Other radiology / imaging study', 'Radiology', 'Specify the study and body area in the order instructions.')
on conflict (name) do nothing;

create function public.submit_consultation_prescription_with_tests(
  target_appointment_id uuid,
  diagnosis_text text,
  medicine_items jsonb,
  test_items jsonb,
  advice_text text,
  override_reason text default ''
)
returns table (rx_number text, verification_code text, version integer)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  appointment_row public.appointments;
  prescription_row public.prescriptions;
  next_version integer;
  generated_rx text;
  generated_code text;
begin
  if public.current_user_role() <> 'doctor' then
    raise exception 'Only a doctor can submit a prescription';
  end if;
  select * into appointment_row
    from public.appointments
    where id = target_appointment_id
    for update;
  if not found or appointment_row.doctor_id <> auth.uid() or appointment_row.status <> 'Awaiting Prescription' then
    raise exception 'End the assigned consultation before submitting its prescription';
  end if;
  if nullif(trim(diagnosis_text), '') is null
    or nullif(trim(advice_text), '') is null
    or medicine_items is null
    or jsonb_typeof(medicine_items) <> 'array'
    or test_items is null
    or jsonb_typeof(test_items) <> 'array'
    or (jsonb_array_length(medicine_items) = 0 and jsonb_array_length(test_items) = 0) then
    raise exception 'Diagnosis, advice, and at least one medicine or test are required';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(medicine_items) as medicine(value)
    where nullif(medicine.value ->> 'name', '') is null
  ) or exists (
    select 1
    from jsonb_array_elements(test_items) as test(value)
    where nullif(test.value ->> 'name', '') is null
  ) then
    raise exception 'Every medicine and test must have a name';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(medicine_items) as medicine(value)
    join public.medicine_catalog catalog
      on catalog.is_controlled
      and (
        strpos(lower(coalesce(medicine.value ->> 'name', '')), lower(catalog.generic)) > 0
        or strpos(lower(coalesce(medicine.value ->> 'generic', '')), lower(catalog.generic)) > 0
        or lower(medicine.value ->> 'name') = lower(catalog.brand)
      )
  ) then
    raise exception 'Controlled medicines cannot be prescribed through this service';
  end if;

  select coalesce(max(p.version), 0) + 1 into next_version
    from public.prescriptions p
    where p.appointment_id = target_appointment_id;
  update public.prescriptions
    set status = 'Superseded'
    where appointment_id = target_appointment_id and status = 'Active';

  generated_rx := 'RX-' || to_char(now() at time zone 'Asia/Dhaka', 'YYYY') || '-' || upper(substr(encode(gen_random_bytes(5), 'hex'), 1, 8));
  generated_code := 'CODE-' || upper(encode(gen_random_bytes(4), 'hex'));
  insert into public.prescriptions (
    rx_number, verification_code, appointment_id, patient_id, doctor_id,
    diagnosis, medicines, tests, advice, allergy_override_reason, version
  ) values (
    generated_rx, generated_code, target_appointment_id, appointment_row.patient_id, appointment_row.doctor_id,
    trim(diagnosis_text), medicine_items, test_items, trim(advice_text), coalesce(trim(override_reason), ''), next_version
  ) returning * into prescription_row;

  insert into public.medicine_corner_items (
    patient_id, name, generic, dosage, instruction, duration, source,
    source_prescription_id, active, stock_quantity, intake_times, schedule_confirmed
  )
  select
    appointment_row.patient_id,
    nullif(medicine ->> 'name', ''),
    coalesce(medicine ->> 'generic', ''),
    coalesce(medicine ->> 'dosage', ''),
    coalesce(medicine ->> 'instruction', ''),
    coalesce(medicine ->> 'duration', ''),
    'prescription',
    prescription_row.id,
    true,
    0,
    '[]'::jsonb,
    false
  from jsonb_array_elements(medicine_items) as medicine
  where nullif(medicine ->> 'name', '') is not null;

  update public.appointments
    set status = 'Completed', prescription_submitted_at = now()
    where id = target_appointment_id;

  return query select generated_rx, generated_code, next_version;
end;
$$;

revoke all on function public.submit_consultation_prescription_with_tests(uuid, text, jsonb, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_consultation_prescription_with_tests(uuid, text, jsonb, jsonb, text, text)
  to authenticated;
