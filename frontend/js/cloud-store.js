const Store = {
  client: null,
  authSession: null,
  sessionUser: null,
  channel: null,
  saveQueue: Promise.resolve(true),
  db: StoreEmptyDatabase(),
  syncedDb: StoreEmptyDatabase(),
  connectionError: null,

  async initialize() {
    for (let attempt = 0; attempt < 100 && !window.MEDICONNECT_SUPABASE_CONFIG; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const config = window.MEDICONNECT_SUPABASE_CONFIG;
    if (!config) {
      throw new Error('Supabase client configuration is missing. Check the Supabase scripts and project settings.');
    }
    if (!window.supabase || !window.supabase.createClient) {
      throw new Error('Supabase client library did not load from the frontend bundle.');
    }

    this.client = window.supabase.createClient(config.url, config.anonKey);
    const { data, error } = await this.client.auth.getSession();
    if (error) throw error;
    this.authSession = data.session;
    await this.refresh(false);

    this.client.auth.onAuthStateChange((event, session) => {
      this.authSession = session;
      window.setTimeout(async () => {
        try {
          await this.refresh();
          this.subscribeToChanges();
        } catch (refreshError) {
          this.reportError('Could not refresh account data', refreshError);
        }
      }, 0);
    });
    this.subscribeToChanges();
  },

  async refresh(emit = true) {
    if (!this.client) throw new Error('Supabase client is not initialized.');
    const db = StoreEmptyDatabase();
    const { data: directory, error: directoryError } = await this.client
      .from('doctor_directory')
      .select('*');
    if (directoryError) throw directoryError;

    (directory || []).forEach(doctor => {
      db.users.push(this.mapDoctor(doctor));
    });

    const userId = this.authSession && this.authSession.user && this.authSession.user.id;
    if (!userId) {
      this.db = db;
      this.syncedDb = this.clone(db);
      this.sessionUser = null;
      if (emit) this.emitUpdate();
      return;
    }

    const results = await Promise.all([
      this.client.from('profiles').select('*'),
      this.client.from('patient_profiles').select('*'),
      this.client.from('doctor_profiles').select('*'),
      this.client.from('health_profiles').select('*'),
      this.client.from('doctor_slots').select('*').order('starts_at'),
      this.client.from('doctor_schedule_settings').select('*'),
      this.client.from('doctor_weekly_hours').select('*').order('weekday'),
      this.client.from('doctor_schedule_blocks').select('*').order('blocked_date'),
      this.client.from('appointments').select('*').order('created_at', { ascending: false }),
      this.client.from('prescriptions').select('*').order('issued_at', { ascending: false }),
      this.client.from('health_records').select('*').order('created_at', { ascending: false }),
      this.client.from('health_record_shares')
        .select('id,patient_id,doctor_id,include_health_profile,record_ids,prescription_ids,appointment_ids,expires_at,revoked_at,last_accessed_at,created_at')
        .order('created_at', { ascending: false }),
      this.client.from('medicine_corner_items').select('*').order('created_at', { ascending: false }),
      this.client.from('medicine_catalog').select('*').order('brand'),
      this.client.from('diagnostic_test_catalog').select('*').order('name'),
      this.client.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(500)
    ]);
    const tableNames = [
      'profiles', 'patient_profiles', 'doctor_profiles', 'health_profiles', 'doctor_slots',
      'doctor_schedule_settings', 'doctor_weekly_hours', 'doctor_schedule_blocks',
      'appointments', 'prescriptions', 'health_records', 'health_record_shares',
      'medicine_corner_items', 'medicine_catalog', 'diagnostic_test_catalog', 'audit_logs'
    ];
    results.forEach((result, index) => {
      if (result.error) throw new Error(`Could not load ${tableNames[index]}: ${result.error.message}`);
    });

    const [
      profilesResult, patientsResult, doctorsResult, healthResult, slotsResult,
      scheduleSettingsResult, weeklyHoursResult, scheduleBlocksResult,
      appointmentsResult, prescriptionsResult, recordsResult, sharesResult, medicineResult,
      catalogResult, testCatalogResult, auditResult
    ] = results;
    const profiles = profilesResult.data || [];
    const patients = this.indexBy(patientsResult.data || [], 'id');
    const doctors = this.indexBy(doctorsResult.data || [], 'id');
    const profileById = this.indexBy(profiles, 'id');

    profiles.forEach(profile => {
      const user = this.mapProfile(profile, patients[profile.id], doctors[profile.id]);
      const index = db.users.findIndex(existing => existing.id === user.id);
      if (index >= 0) db.users[index] = user;
      else db.users.push(user);
    });

    (healthResult.data || []).forEach(profile => {
      db.healthProfiles[profile.patient_id] = {
        patientId: profile.patient_id,
        bloodGroup: profile.blood_group || '',
        allergies: profile.allergies || [],
        conditions: profile.conditions || [],
        activeMedications: profile.active_medications || [],
        reports: profile.reports || [],
        updatedAt: profile.updated_at
      };
    });

    const slots = slotsResult.data || [];
    const slotById = this.indexBy(slots, 'id');
    db.slots = slots.map(slot => ({
      id: slot.id,
      doctorId: slot.doctor_id,
      label: this.formatSlot(slot.starts_at),
      startTimeISO: slot.starts_at,
      modes: slot.modes || [],
      status: slot.status,
      isBooked: slot.status !== 'available',
      durationMinutes: slot.appointment_duration_minutes || 30,
      generatedBySchedule: Boolean(slot.generated_by_schedule),
      dayBlocked: Boolean(slot.day_blocked)
    }));
    db.doctorScheduleSettings = (scheduleSettingsResult.data || []).reduce((result, settings) => {
      result[settings.doctor_id] = {
        doctorId: settings.doctor_id,
        slotDurationMinutes: settings.slot_duration_minutes,
        bookingWindowDays: settings.booking_window_days,
        maxAppointmentsPerDay: settings.max_appointments_per_day,
        updatedAt: settings.updated_at
      };
      return result;
    }, {});
    db.doctorWeeklyHours = (weeklyHoursResult.data || []).map(hours => ({
      doctorId: hours.doctor_id,
      weekday: hours.weekday,
      startTime: hours.start_time,
      endTime: hours.end_time,
      breakStart: hours.break_start,
      breakEnd: hours.break_end
    }));
    db.doctorScheduleBlocks = (scheduleBlocksResult.data || []).map(block => ({
      doctorId: block.doctor_id,
      date: block.blocked_date
    }));

    const appointmentRows = appointmentsResult.data || [];
    const participants = await Promise.all(appointmentRows.map(async appointment => {
      const { data: participantData, error: participantError } = await this.client.rpc(
        'get_consultation_participants',
        { target_appointment_id: appointment.id }
      );
      if (participantError) throw new Error(`Could not load consultation participants: ${participantError.message}`);
      return { appointment, participant: Array.isArray(participantData) ? participantData[0] : participantData };
    }));

    participants.forEach(({ appointment, participant }) => {
      if (participant) {
        this.addParticipantUser(db.users, participant, profileById, doctors);
      }
      const slot = slotById[appointment.slot_id];
      db.appointments.push({
        id: appointment.id,
        patientId: appointment.patient_id,
        doctorId: appointment.doctor_id,
        slotId: appointment.slot_id,
        slotLabel: slot ? this.formatSlot(slot.starts_at) : '',
        startTimeISO: slot ? slot.starts_at : '',
        mode: appointment.mode,
        reason: appointment.reason,
        attachedReports: appointment.attached_reports || [],
        status: appointment.status,
        clinicalNotes: appointment.clinical_notes || '',
        chat: appointment.chat || [],
        prescriptionDraft: appointment.prescription_draft || undefined,
        decisionReason: appointment.decision_reason || '',
        callStartedAt: appointment.call_started_at,
        patientJoinedAt: appointment.patient_joined_at,
        callEndedAt: appointment.call_ended_at,
        createdAt: appointment.created_at
      });
    });

    const doctorById = this.indexBy(db.users.filter(user => user.role === 'doctor'), 'id');
    const patientById = this.indexBy(db.users.filter(user => user.role === 'patient'), 'id');
    db.prescriptions = (prescriptionsResult.data || []).map(prescription => {
      const doctor = doctorById[prescription.doctor_id] || {};
      const patient = patientById[prescription.patient_id] || {};
      return {
        id: prescription.id,
        rxNo: prescription.rx_number,
        verificationCode: prescription.verification_code,
        appointmentId: prescription.appointment_id,
        patientId: prescription.patient_id,
        patientName: patient.fullName || '',
        patientAgeGender: this.ageGender(patient.dob, patient.gender),
        doctorId: prescription.doctor_id,
        doctorName: doctor.fullName || '',
        bmdcNo: doctor.bmdcNo || '',
        diagnosis: prescription.diagnosis,
        medicines: prescription.medicines || [],
        tests: prescription.tests || [],
        advice: prescription.advice,
        allergyOverrideReason: prescription.allergy_override_reason || '',
        issuedAtISO: prescription.issued_at,
        issuedAt: this.formatDate(prescription.issued_at),
        version: prescription.version,
        status: prescription.status
      };
    });

    db.healthRecords = (recordsResult.data || []).map(record => ({
      id: record.id,
      patientId: record.patient_id,
      recordType: record.record_type,
      title: record.title,
      recordDate: record.record_date || '',
      fileName: record.file_name,
      contentType: record.content_type || '',
      sizeBytes: record.size_bytes,
      storagePath: record.storage_path,
      legacyReference: record.legacy_reference,
      createdAt: record.created_at
    }));
    db.healthRecordShares = (sharesResult.data || []).map(share => ({
      id: share.id,
      patientId: share.patient_id,
      doctorId: share.doctor_id,
      includeHealthProfile: share.include_health_profile,
      recordIds: share.record_ids || [],
      prescriptionIds: share.prescription_ids || [],
      appointmentIds: share.appointment_ids || [],
      expiresAt: share.expires_at,
      revokedAt: share.revoked_at,
      lastAccessedAt: share.last_accessed_at,
      createdAt: share.created_at
    }));

    const prescriptionById = this.indexBy(db.prescriptions, 'id');
    db.medicineCorner = (medicineResult.data || []).map(item => {
      const sourcePrescription = prescriptionById[item.source_prescription_id];
      const savedIntakeTimes = item.intake_times || [];
      return {
        id: item.id,
        patientId: item.patient_id,
        name: item.name,
        generic: item.generic,
        dosage: item.dosage,
        instruction: item.instruction,
        duration: item.duration,
        source: item.source,
        sourcePrescriptionNo: sourcePrescription ? sourcePrescription.rxNo : '',
        sourceDoctorName: sourcePrescription ? sourcePrescription.doctorName : '',
        active: item.active,
        stockQuantity: Number(item.stock_quantity),
        intakeTimes: savedIntakeTimes.length ? savedIntakeTimes : this.deriveIntakeSchedule(item.dosage),
        scheduleConfirmed: item.schedule_confirmed,
        doseLog: item.dose_log || {},
        remindersSent: item.reminders_sent || [],
        createdAt: item.created_at
      };
    });

    db.medicineCatalog = (catalogResult.data || []).map(item => ({
      id: item.id,
      brand: item.brand,
      generic: item.generic,
      category: item.category,
      allergyTag: item.allergy_tag,
      isControlled: item.is_controlled
    }));
    db.diagnosticTestCatalog = (testCatalogResult.data || []).map(item => ({
      id: item.id,
      name: item.name,
      category: item.category,
      preparation: item.preparation
    }));
    db.auditLogs = (auditResult.data || []).map(log => ({
      id: `AUD-${log.id}`,
      timestamp: this.formatDateTime(log.created_at),
      actor: log.actor_name,
      action: log.action,
      target: log.target,
      details: log.details
    }));

    db.slots.forEach(slot => {
      if (appointmentRows.some(appointment =>
        appointment.slot_id === slot.id &&
        !['Rejected', 'Cancelled', 'Completed'].includes(appointment.status)
      )) slot.isBooked = true;
    });

    this.db = db;
    this.syncedDb = this.clone(db);
    this.sessionUser = db.users.find(user => user.id === userId) || null;
    if (!this.sessionUser) throw new Error('Your authenticated account has no MediConnect profile.');
    if (emit) this.emitUpdate();
  },

  mapDoctor(doctor) {
    return {
      id: doctor.id,
      role: 'doctor',
      fullName: doctor.full_name,
      initials: doctor.initials || this.initials(doctor.full_name),
      bmdcNo: doctor.bmdc_number,
      specialty: doctor.specialty,
      degrees: doctor.degrees,
      experienceYears: doctor.experience_years,
      languages: doctor.languages || [],
      feeBDT: Number(doctor.fee_bdt),
      modes: doctor.modes || [],
      bio: doctor.bio,
      rating: Number(doctor.rating),
      reviewCount: doctor.review_count,
      status: 'Approved'
    };
  },

  mapProfile(profile, patient, doctor) {
    const user = {
      id: profile.id,
      role: profile.role,
      fullName: profile.full_name,
      initials: profile.initials || this.initials(profile.full_name),
      email: profile.email,
      mobile: profile.phone || '',
      status: profile.status,
      createdAt: profile.created_at
    };
    if (patient) {
      user.dob = patient.date_of_birth || '';
      user.gender = patient.gender || '';
      user.nidNo = patient.nid_number || '';
      user.guardianNid = patient.guardian_nid || '';
    }
    if (doctor) {
      user.bmdcNo = doctor.bmdc_number;
      user.specialty = doctor.specialty;
      user.degrees = doctor.degrees;
      user.experienceYears = doctor.experience_years;
      user.languages = doctor.languages || [];
      user.feeBDT = Number(doctor.fee_bdt);
      user.modes = doctor.modes || [];
      user.bio = doctor.bio;
      user.rating = Number(doctor.rating);
      user.reviewCount = doctor.review_count;
    }
    return user;
  },

  addParticipantUser(users, participant, profiles, doctorProfiles) {
    const doctor = users.find(user => user.id === participant.doctor_id);
    if (!doctor) {
      const directoryDoctor = users.find(user => user.role === 'doctor' && user.id === participant.doctor_id);
      if (directoryDoctor) return;
      const details = doctorProfiles[participant.doctor_id];
      users.push({
        id: participant.doctor_id,
        role: 'doctor',
        fullName: participant.doctor_name,
        initials: participant.doctor_initials || this.initials(participant.doctor_name),
        bmdcNo: participant.bmdc_number,
        specialty: details ? details.specialty : '',
        degrees: details ? details.degrees : '',
        experienceYears: details ? details.experience_years : 0,
        languages: details ? details.languages : [],
        feeBDT: details ? Number(details.fee_bdt) : 0,
        modes: details ? details.modes : [],
        bio: details ? details.bio : '',
        status: 'Approved'
      });
    }
    if (!users.some(user => user.id === participant.patient_id)) {
      const patientProfile = profiles[participant.patient_id];
      users.push({
        id: participant.patient_id,
        role: 'patient',
        fullName: participant.patient_name,
        dob: participant.patient_date_of_birth || '',
        gender: participant.patient_gender || '',
        status: patientProfile ? patientProfile.status : 'Verified'
      });
    }
  },

  async signIn(email, password) {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    this.authSession = data.session;
    await this.refresh();
    return this.sessionUser;
  },

  async signUp(payload) {
    const { data, error } = await this.client.auth.signUp({
      email: payload.email,
      password: payload.password,
      options: {
        emailRedirectTo: `${window.location.origin}/login.html`,
        data: {
          role: payload.role,
          full_name: payload.fullName,
          initials: payload.initials,
          phone: payload.mobile,
          date_of_birth: payload.dob,
          gender: payload.gender,
          nid_number: payload.nidNo,
          guardian_nid: payload.guardianNid,
          bmdc_number: payload.bmdcNo,
          specialty: payload.specialty,
          degrees: payload.degrees,
          experience_years: payload.experienceYears,
          fee_bdt: payload.feeBDT,
          modes: payload.modes,
          languages: payload.languages,
          bio: payload.bio
        }
      }
    });
    if (error) throw error;
    this.authSession = data.session;
    if (data.session) await this.refresh();
    return data;
  },

  async signOut() {
    const { error } = await this.client.auth.signOut();
    if (error) throw error;
    this.authSession = null;
    this.sessionUser = null;
    await this.refresh();
  },

  getDB() {
    return this.db;
  },

  getSession() {
    return this.sessionUser;
  },

  setSession() {
    throw new Error('Use Supabase signIn or signOut to manage sessions.');
  },

  saveDB(db) {
    this.db = db;
    const target = this.clone(db);
    const save = this.saveQueue.then(async () => {
      if (!this.authSession || !this.sessionUser) {
        throw new Error('Sign in before saving account data.');
      }
      await this.persistChanges(this.syncedDb, target);
      this.syncedDb = this.clone(target);
      await this.refresh();
      return true;
    });
    this.saveQueue = save.catch(error => {
      this.db = this.clone(this.syncedDb);
      this.emitUpdate();
      this.reportError('Could not save your changes to Supabase', error);
      return false;
    });
    return this.saveQueue;
  },

  async persistChanges(previous, next) {
    const user = this.sessionUser;
    const currentProfile = next.users.find(item => item.id === user.id);
    const previousProfile = previous.users.find(item => item.id === user.id);
    if (currentProfile && previousProfile && this.changed(previousProfile, currentProfile)) {
      const profileChanges = {};
      if (currentProfile.fullName !== previousProfile.fullName) profileChanges.full_name = currentProfile.fullName;
      if (currentProfile.mobile !== previousProfile.mobile) profileChanges.phone = currentProfile.mobile || null;
      if (Object.keys(profileChanges).length) {
        await this.must(this.client.from('profiles').update(profileChanges).eq('id', user.id));
      }

      if (user.role === 'patient') {
        const patientChanges = {};
        if (currentProfile.dob !== previousProfile.dob) patientChanges.date_of_birth = currentProfile.dob || null;
        if (currentProfile.gender !== previousProfile.gender) patientChanges.gender = currentProfile.gender || null;
        if (currentProfile.nidNo !== previousProfile.nidNo) patientChanges.nid_number = currentProfile.nidNo || null;
        if (currentProfile.guardianNid !== previousProfile.guardianNid) patientChanges.guardian_nid = currentProfile.guardianNid || null;
        if (Object.keys(patientChanges).length) {
          await this.must(this.client.from('patient_profiles').update(patientChanges).eq('id', user.id));
        }
      } else if (user.role === 'doctor') {
        const doctorFields = {
          specialty: 'specialty',
          degrees: 'degrees',
          experienceYears: 'experience_years',
          languages: 'languages',
          feeBDT: 'fee_bdt',
          modes: 'modes',
          bio: 'bio'
        };
        const doctorChanges = {};
        Object.keys(doctorFields).forEach(key => {
          if (JSON.stringify(currentProfile[key]) !== JSON.stringify(previousProfile[key])) {
            doctorChanges[doctorFields[key]] = currentProfile[key];
          }
        });
        if (Object.keys(doctorChanges).length) {
          await this.must(this.client.from('doctor_profiles').update(doctorChanges).eq('id', user.id));
        }
      }
    }

    if (user.role === 'admin') {
      const oldUsers = this.indexBy(previous.users, 'id');
      for (const changedUser of next.users) {
        const oldUser = oldUsers[changedUser.id];
        if (oldUser && oldUser.status !== changedUser.status) {
          await this.must(this.client.from('profiles').update({ status: changedUser.status }).eq('id', changedUser.id));
        }
      }
    }

    const oldHealth = previous.healthProfiles || {};
    for (const patientId of Object.keys(next.healthProfiles || {})) {
      const item = next.healthProfiles[patientId];
      if (patientId !== user.id || !this.changed(oldHealth[patientId], item)) continue;
      await this.must(this.client.from('health_profiles').upsert({
        patient_id: patientId,
        blood_group: item.bloodGroup || null,
        allergies: item.allergies || [],
        conditions: item.conditions || [],
        active_medications: item.activeMedications || [],
        reports: item.reports || []
      }, { onConflict: 'patient_id' }));
    }

    const oldSlots = this.indexBy(previous.slots || [], 'id');
    const newSlots = this.indexBy(next.slots || [], 'id');
    const newSlotsToPublish = (next.slots || []).filter(slot => !oldSlots[slot.id]);
    if (newSlotsToPublish.length) {
      await this.publishDoctorSlots(newSlotsToPublish);
    }
    for (const slot of next.slots || []) {
      const oldSlot = oldSlots[slot.id];
      if (oldSlot && (oldSlot.startTimeISO !== slot.startTimeISO || this.changed(oldSlot.modes, slot.modes))) {
        throw new Error('Change published times through the schedule controls.');
      }
    }
    for (const slotId of Object.keys(oldSlots)) {
      if (!newSlots[slotId]) await this.must(this.client.from('doctor_slots').delete().eq('id', slotId));
    }

    const oldAppointments = this.indexBy(previous.appointments || [], 'id');
    const newAppointments = this.indexBy(next.appointments || [], 'id');
    const addedPrescriptions = (next.prescriptions || []).filter(prescription =>
      !(previous.prescriptions || []).some(old => old.rxNo === prescription.rxNo)
    );

    for (const appointment of next.appointments || []) {
      const oldAppointment = oldAppointments[appointment.id];
      if (!oldAppointment) {
        await this.must(this.client.from('appointments').insert({
          id: appointment.id,
          patient_id: appointment.patientId,
          doctor_id: appointment.doctorId,
          slot_id: appointment.slotId,
          mode: appointment.mode,
          reason: appointment.reason,
          attached_reports: appointment.attachedReports || [],
          chat: appointment.chat || []
        }));
        continue;
      }

      if (appointment.status !== oldAppointment.status) {
        await this.persistAppointmentTransition(oldAppointment, appointment, addedPrescriptions);
      }
      if (appointment.patientJoinedAt !== oldAppointment.patientJoinedAt && appointment.patientJoinedAt) {
        await this.must(this.client.rpc('join_consultation', { target_appointment_id: appointment.id }));
      }

      const oldChat = oldAppointment.chat || [];
      const newChat = appointment.chat || [];
      for (const message of newChat.slice(oldChat.length)) {
        await this.must(this.client.rpc('send_consultation_message', {
          target_appointment_id: appointment.id,
          message_text: message.text
        }));
      }

      const changes = {};
      if (appointment.clinicalNotes !== oldAppointment.clinicalNotes) changes.clinical_notes = appointment.clinicalNotes || '';
      if (this.changed(appointment.prescriptionDraft, oldAppointment.prescriptionDraft)) {
        changes.prescription_draft = appointment.prescriptionDraft || null;
      }
      if (Object.keys(changes).length) {
        await this.must(this.client.from('appointments').update(changes).eq('id', appointment.id));
      }
    }
    for (const appointmentId of Object.keys(oldAppointments)) {
      if (!newAppointments[appointmentId]) {
        throw new Error('Appointments cannot be deleted from the client.');
      }
    }

    for (const prescription of addedPrescriptions) {
      const { data, error } = await this.client.rpc('submit_consultation_prescription_with_tests', {
        target_appointment_id: prescription.appointmentId,
        diagnosis_text: prescription.diagnosis,
        medicine_items: prescription.medicines,
        test_items: prescription.tests || [],
        advice_text: prescription.advice,
        override_reason: prescription.allergyOverrideReason || ''
      });
      if (error) throw error;
      if (!data || !data.length) throw new Error('The prescription was not returned by the database.');
    }

    const oldMedicine = this.indexBy(previous.medicineCorner || [], 'id');
    const newMedicine = this.indexBy(next.medicineCorner || [], 'id');
    for (const item of next.medicineCorner || []) {
      if (item.source === 'prescription' && addedPrescriptions.some(rx => rx.rxNo === item.sourcePrescriptionNo)) continue;
      const oldItem = oldMedicine[item.id];
      if (oldItem && !this.changed(oldItem, item)) continue;
      const sourceRx = item.sourcePrescriptionNo
        ? (next.prescriptions || []).find(rx => rx.rxNo === item.sourcePrescriptionNo)
        : null;
      let sourcePrescriptionId = sourceRx && sourceRx.id;
      if (!sourcePrescriptionId && item.sourcePrescriptionNo) {
        const { data, error } = await this.client.from('prescriptions')
          .select('id').eq('rx_number', item.sourcePrescriptionNo).maybeSingle();
        if (error) throw error;
        sourcePrescriptionId = data && data.id;
      }
      const row = {
        id: item.id,
        patient_id: item.patientId,
        name: item.name,
        generic: item.generic || '',
        dosage: item.dosage || '',
        instruction: item.instruction || '',
        duration: item.duration || '',
        source: item.source === 'prescription' || item.source === 'external-prescription' ? item.source : 'patient',
        source_prescription_id: sourcePrescriptionId || null,
        active: item.active !== false,
        stock_quantity: Number(item.stockQuantity) || 0,
        intake_times: item.intakeTimes || [],
        schedule_confirmed: Boolean(item.scheduleConfirmed),
        dose_log: item.doseLog || {},
        reminders_sent: item.remindersSent || []
      };
      await this.must(this.client.from('medicine_corner_items').upsert(row));
    }
    for (const itemId of Object.keys(oldMedicine)) {
      if (!newMedicine[itemId]) await this.must(this.client.from('medicine_corner_items').delete().eq('id', itemId));
    }

    if (user.role === 'admin') {
      const oldCatalog = this.indexBy(previous.medicineCatalog || [], 'id');
      for (const item of next.medicineCatalog || []) {
        if (oldCatalog[item.id]) continue;
        await this.must(this.client.from('medicine_catalog').insert({
          brand: item.brand,
          generic: item.generic,
          category: item.category || '',
          allergy_tag: item.allergyTag || '',
          is_controlled: Boolean(item.isControlled)
        }));
      }
    }

    const oldLogs = this.indexBy(previous.auditLogs || [], 'id');
    for (const log of next.auditLogs || []) {
      if (oldLogs[log.id]) continue;
      await this.must(this.client.from('audit_logs').insert({
        actor_id: user.id,
        actor_name: log.actor || user.fullName,
        action: log.action,
        target: log.target,
        details: log.details || ''
      }));
    }
  },

  async persistAppointmentTransition(previous, next, prescriptions) {
    if (next.status === 'Completed' && prescriptions.some(rx => rx.appointmentId === next.id)) {
      if (previous.status === 'Awaiting Prescription') return;
      throw new Error('Issue the prescription before ending the consultation.');
    }
    if (previous.status === 'Requested' && ['Confirmed', 'Rejected'].includes(next.status)) {
      await this.must(this.client.rpc('respond_to_consultation', {
        target_appointment_id: next.id,
        accept_request: next.status === 'Confirmed',
        reason: next.decisionReason || ''
      }));
      return;
    }
    if (previous.status === 'Confirmed' && next.status === 'InProgress') {
      await this.must(this.client.rpc('start_consultation', { target_appointment_id: next.id }));
      return;
    }
    if (previous.status === 'InProgress' && next.status === 'Completed') {
      await this.must(this.client.rpc('end_consultation', {
        target_appointment_id: next.id,
        notes: next.clinicalNotes || ''
      }));
      return;
    }
    if (['Requested', 'Confirmed'].includes(previous.status) && next.status === 'Cancelled') {
      const rpcName = this.sessionUser.role === 'admin' ? 'admin_cancel_appointment' : 'cancel_appointment';
      await this.must(this.client.rpc(rpcName, { target_appointment_id: next.id }));
      return;
    }
    throw new Error(`Unsupported consultation status change: ${previous.status} to ${next.status}.`);
  },

  subscribeToChanges() {
    if (!this.client || !this.authSession) {
      if (this.channel) this.client.removeChannel(this.channel);
      this.channel = null;
      return;
    }
    if (this.channel) this.client.removeChannel(this.channel);
    this.channel = this.client.channel(`mediconnect-${this.authSession.user.id}`, {
      config: { private: true }
    })
      .on('postgres_changes', { event: '*', schema: 'public' }, () => {
        window.clearTimeout(this.refreshTimer);
        this.refreshTimer = window.setTimeout(async () => {
          try {
            await this.refresh();
          } catch (error) {
            this.reportError('Could not update live data', error);
          }
        }, 150);
      })
      .subscribe(status => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.reportError('Supabase Realtime is unavailable', new Error(status));
        }
      });
  },

  async verifyPrescription(rxNo, code) {
    const { data, error } = await this.client.rpc('verify_prescription', {
      target_rx_number: rxNo,
      target_code: code
    });
    if (error) throw error;
    return Array.isArray(data) ? data[0] || null : data;
  },

  async uploadHealthRecord(file, recordDate) {
    const user = this.sessionUser;
    if (!user || user.role !== 'patient') throw new Error('Sign in as a patient to upload a health record.');
    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    const extension = String(file.name || '').split('.').pop().toLowerCase();
    const allowedExtensions = ['pdf', 'jpg', 'jpeg', 'png'];
    const contentType = file.type || ({
      pdf: 'application/pdf',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png'
    })[extension];
    if (!file.size || file.size > 5 * 1024 * 1024 ||
      !allowedExtensions.includes(extension) || !allowedTypes.includes(contentType) ||
      (file.type && !allowedTypes.includes(file.type))) {
      throw new Error('Choose a non-empty PDF, JPG, or PNG file no larger than 5 MB.');
    }

    const id = this.createId();
    const storagePath = `${user.id}/${id}/report.${extension}`;
    const bucket = this.client.storage.from('patient-health-records');
    const { error: uploadError } = await bucket.upload(storagePath, file, {
      contentType,
      upsert: false
    });
    if (uploadError) throw uploadError;

    let record;
    try {
      record = await this.must(this.client.from('health_records').insert({
        id,
        patient_id: user.id,
        record_type: 'lab_report',
        title: file.name,
        record_date: recordDate || null,
        file_name: file.name,
        content_type: contentType,
        size_bytes: file.size,
        storage_path: storagePath,
        legacy_reference: false
      }).select('*').single());
    } catch (error) {
      const { error: cleanupError } = await bucket.remove([storagePath]);
      if (cleanupError) {
        throw new Error(`${error.message} The uploaded file could not be cleaned up: ${cleanupError.message}`);
      }
      throw error;
    }
    try {
      await this.refresh();
    } catch (error) {
      this.reportError('Report uploaded, but record history could not be refreshed', error);
    }
    return record;
  },

  async createSignedHealthRecordUrl(storagePath) {
    const { data, error } = await this.client.storage
      .from('patient-health-records')
      .createSignedUrl(storagePath, 60);
    if (error) throw error;
    if (!data || !data.signedUrl) throw new Error('Supabase did not return a secure document link.');
    return data.signedUrl;
  },

  async createHealthPassportShare(share) {
    const { data, error } = await this.client.rpc('create_health_passport_share', {
      target_doctor_id: share.doctorId,
      target_include_health_profile: share.includeHealthProfile,
      target_record_ids: share.recordIds,
      target_prescription_ids: share.prescriptionIds,
      target_appointment_ids: share.appointmentIds,
      target_token_hash: share.tokenHash,
      target_expires_at: share.expiresAt
    });
    if (error) throw error;
    return data;
  },

  async getSharedHealthPassport(tokenHash) {
    const { data, error } = await this.client.rpc('get_shared_health_passport', {
      target_token_hash: tokenHash
    });
    if (error) throw error;
    return data;
  },

  async listDoctorHealthPassportShares() {
    const { data, error } = await this.client.rpc('list_doctor_health_passport_shares');
    if (error) throw error;
    return data || [];
  },

  async getDoctorHealthPassportShare(shareId) {
    const { data, error } = await this.client.rpc('get_doctor_health_passport_share', {
      target_share_id: shareId
    });
    if (error) throw error;
    return data;
  },

  async getConsultationMedicalHistory(appointmentId) {
    const { data, error } = await this.client.rpc('get_consultation_medical_history', {
      target_appointment_id: appointmentId
    });
    if (error) throw error;
    return data;
  },

  async setDoctorSlotAvailability(slotId, makeAvailable) {
    const { error } = await this.client.rpc('set_doctor_slot_availability', {
      target_slot_id: slotId,
      make_available: makeAvailable
    });
    if (error) throw error;
    await this.refresh();
  },

  async saveDoctorWeeklySchedule(schedule) {
    if (!this.sessionUser || this.sessionUser.role !== 'doctor' || this.sessionUser.status !== 'Approved') {
      throw new Error('Only approved doctors can publish a weekly schedule.');
    }
    const { data, error } = await this.client.rpc('save_doctor_weekly_schedule', {
      target_slot_duration_minutes: schedule.slotDurationMinutes,
      target_booking_window_days: schedule.bookingWindowDays,
      target_max_appointments_per_day: schedule.maxAppointmentsPerDay,
      target_weekly_hours: schedule.weeklyHours
    });
    if (error) throw error;
    await this.refresh();
    return data;
  },

  async ensureDoctorScheduleSlots(doctorId) {
    const { data, error } = await this.client.rpc('ensure_doctor_schedule_slots', {
      target_doctor_id: doctorId
    });
    if (error) throw error;
    await this.refresh();
    return data;
  },

  async setDoctorScheduleDayBlock(date, blockDate) {
    if (!this.sessionUser || this.sessionUser.role !== 'doctor' || this.sessionUser.status !== 'Approved') {
      throw new Error('Only approved doctors can block schedule dates.');
    }
    const { data, error } = await this.client.rpc('set_doctor_schedule_day_block', {
      target_date: date,
      block_date: blockDate
    });
    if (error) throw error;
    await this.refresh();
    return data;
  },

  async publishDoctorSlots(slots) {
    if (!this.sessionUser || this.sessionUser.role !== 'doctor') {
      throw new Error('Sign in as a doctor to publish availability.');
    }
    if (this.sessionUser.status !== 'Approved') {
      throw new Error('Only approved doctors can publish availability.');
    }
    if (!Array.isArray(slots) || slots.length < 1 || slots.length > 12) {
      throw new Error('Publish between 1 and 12 appointment times at once.');
    }
    if (slots.some(slot => !slot.startTimeISO || !Array.isArray(slot.modes) || !slot.modes.length)) {
      throw new Error('Each appointment time needs a start time and at least one consultation type.');
    }
    const targetSlots = slots.map(slot => ({
      starts_at: slot.startTimeISO,
      modes: slot.modes,
      appointment_duration_minutes: slot.durationMinutes || 30
    }));
    const { data, error } = await this.client.rpc('publish_doctor_one_off_slots', {
      target_slots: targetSlots
    });
    if (error) throw error;
    await this.refresh();
    return data;
  },

  async revokeHealthPassportShare(shareId) {
    const { error } = await this.client.rpc('revoke_health_passport_share', {
      target_share_id: shareId
    });
    if (error) throw error;
  },

  async must(query) {
    const { data, error } = await query;
    if (error) throw error;
    return data;
  },

  addPrescriptionToMedicineCorner(db, prescription) {
    if (!Array.isArray(db.medicineCorner)) db.medicineCorner = [];
    prescription.medicines.forEach(medicine => {
      const id = this.createId();
      db.medicineCorner.push({
        id,
        patientId: prescription.patientId,
        name: medicine.name,
        generic: medicine.generic,
        dosage: medicine.dosage,
        instruction: medicine.instruction,
        duration: medicine.duration,
        source: 'prescription',
        sourcePrescriptionNo: prescription.rxNo,
        sourceDoctorName: prescription.doctorName,
        active: true,
        stockQuantity: 0,
        intakeTimes: this.deriveIntakeSchedule(medicine.dosage),
        scheduleConfirmed: false,
        doseLog: {},
        remindersSent: [],
        createdAt: new Date().toISOString()
      });
    });
  },

  deriveIntakeSchedule(dosage) {
    const parts = String(dosage || '').split(/\s*[+-]\s*/);
    if (parts.length !== 3 || parts.some(part => !/^\d+(?:\.\d+)?$/.test(part))) return [];
    const defaults = ['08:00', '14:00', '20:00'];
    return parts.map((part, index) => ({
      time: defaults[index],
      units: Number(part)
    })).filter(dose => dose.units > 0);
  },

  addAuditLog(actor, action, target, details) {
    const db = this.getDB();
    db.auditLogs.unshift({
      id: `LOCAL-${this.createId()}`,
      timestamp: this.formatDateTime(new Date().toISOString()),
      actor,
      action,
      target,
      details
    });
    return this.saveDB(db);
  },

  createId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  },

  formatSlot(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    }).format(new Date(value));
  },

  formatDate(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }).format(new Date(value));
  },

  formatDateTime(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(new Date(value));
  },

  calculateAge(dob) {
    if (!dob) return null;
    const [birthYear, birthMonth, birthDay] = String(dob).split('-').map(Number);
    if (!birthYear || !birthMonth || !birthDay) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const today = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
    let age = today.year - birthYear;
    if (today.month < birthMonth || (today.month === birthMonth && today.day < birthDay)) age -= 1;
    return age < 0 ? null : age;
  },

  ageGender(dob, gender) {
    const age = this.calculateAge(dob);
    const shortGender = gender === 'Female' ? 'F' : gender === 'Male' ? 'M' : '';
    return `${age === null ? 'Unknown' : age}${shortGender ? `, ${shortGender}` : ''}`;
  },

  initials(name) {
    return String(name || '').split(/\s+/).filter(Boolean).map(part => part[0]).join('').substring(0, 2).toUpperCase();
  },

  changed(first, second) {
    return JSON.stringify(first) !== JSON.stringify(second);
  },

  clone(value) {
    return JSON.parse(JSON.stringify(value));
  },

  indexBy(rows, key) {
    return (rows || []).reduce((result, row) => {
      result[row[key]] = row;
      return result;
    }, {});
  },

  emitUpdate() {
    window.dispatchEvent(new CustomEvent('mediconnect:updated'));
  },

  reportError(message, error) {
    console.error(message, error);
    if (typeof App !== 'undefined' && typeof App.toast === 'function') {
      App.toast(`${message}: ${error && error.message ? error.message : 'Unknown error'}`, 'error');
    }
  }
};

function StoreEmptyDatabase() {
  return {
    users: [],
    healthProfiles: {},
    healthRecords: [],
    healthRecordShares: [],
    slots: [],
    doctorScheduleSettings: {},
    doctorWeeklyHours: [],
    doctorScheduleBlocks: [],
    appointments: [],
    prescriptions: [],
    medicineCorner: [],
    medicineCatalog: [],
    diagnosticTestCatalog: [],
    auditLogs: []
  };
}

Store.ready = Store.initialize().catch(error => {
  Store.connectionError = error;
  Store.reportError('Could not connect to Supabase', error);
});
