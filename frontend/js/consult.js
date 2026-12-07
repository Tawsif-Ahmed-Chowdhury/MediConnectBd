let currentUser = null;
let currentAppt = null;
let patientUser = null;
let doctorUser = null;
let patientAllergies = [];
let consultationMedicalHistory = null;
let rxItems = [];
let rxTests = [];

document.addEventListener('DOMContentLoaded', async () => {
  await Store.ready;
  currentUser = App.requireAuth(['patient', 'doctor']);
  if (!currentUser) return;

  App.initNavigation('consult');
  App.renderFooter();

  const db = Store.getDB();
  const apptId = App.getQueryParam('id');
  currentAppt = db.appointments.find(a => a.id === apptId);
  if (!currentAppt) {
    App.toast('No consultation record was found.', 'error');
    window.location.href = currentUser.role === 'doctor' ? 'schedule.html' : 'profile.html';
    return;
  }
  if (currentUser.role === 'doctor' && currentAppt.doctorId !== currentUser.id) {
    App.toast('This consultation is not assigned to your account.', 'error');
    window.location.href = 'schedule.html';
    return;
  }
  if (currentUser.role === 'patient' && currentAppt.patientId !== currentUser.id) {
    App.toast('This consultation is not assigned to your account.', 'error');
    window.location.href = 'profile.html';
    return;
  }

  patientUser = db.users.find(u => u.id === currentAppt.patientId);
  doctorUser = db.users.find(u => u.id === currentAppt.doctorId);
  if (!patientUser || !doctorUser) {
    App.toast('The patient or doctor record could not be found.', 'error');
    window.location.href = currentUser.role === 'doctor' ? 'schedule.html' : 'profile.html';
    return;
  }
  patientAllergies = (db.healthProfiles[patientUser.id] || {}).allergies || [];

  if (currentUser.role === 'doctor') {
    document.getElementById('doctor-notes-card').style.display = 'block';
    document.getElementById('clinical-notes-input').value = currentAppt.clinicalNotes || '';
    populateConsultMedicineSelect();
    loadPrescriptionDraft();
    loadConsultationMedicalHistory();
    await Store.addAuditLog(
      `${currentUser.fullName} (${currentUser.id})`,
      'ACCESS_CONSULTATION_RECORD',
      `Appt #${currentAppt.id}`,
      'Opened consultation room; patient health history is shown only when appointment permissions allow.'
    );
  }

  renderConsultationRoom();
  window.setInterval(renderConsultationRoom, 1000);
  window.addEventListener('storage', renderConsultationRoom);
});

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function renderConsultationRoom() {
  if (!currentAppt) return;
  const db = Store.getDB();
  const latest = db.appointments.find(a => a.id === currentAppt.id);
  if (!latest) return;
  currentAppt = latest;

  const stateLabel = currentAppt.status;
  const roomStatus = document.getElementById('room-status');
  roomStatus.textContent = stateLabel;
  roomStatus.className = `badge ${['Requested', 'Confirmed', 'Awaiting Prescription'].includes(stateLabel) ? 'badge-warning' : stateLabel === 'Rejected' || stateLabel === 'Cancelled' ? 'badge-danger' : 'badge-verified'}`;

  const peer = currentUser.role === 'doctor' ? patientUser : doctorUser;
  const peerInitials = currentUser.role === 'doctor'
    ? patientUser.fullName.split(' ').map(word => word[0]).join('').substring(0, 2)
    : doctorUser.initials;
  document.getElementById('stage-avatar').textContent = peerInitials;
  const title = document.getElementById('stage-title');
  const subtitle = document.getElementById('stage-subtitle');
  const startButton = document.getElementById('btn-start-call');
  const joinButton = document.getElementById('btn-join-call');
  const endButton = document.getElementById('btn-end-call');
  startButton.style.display = 'none';
  joinButton.style.display = 'none';
  endButton.style.display = 'none';

  if (stateLabel === 'Requested') {
    title.textContent = 'Waiting for the doctor to review this request';
    subtitle.textContent = currentAppt.slotLabel;
  } else if (stateLabel === 'Confirmed') {
    title.textContent = currentUser.role === 'doctor' ? 'Appointment accepted — start when ready' : 'Waiting for the doctor to start the consultation';
    subtitle.textContent = `${currentAppt.slotLabel} • ${currentAppt.mode}`;
    if (currentUser.role === 'doctor') startButton.style.display = 'inline-flex';
  } else if (stateLabel === 'InProgress') {
    const elapsed = currentAppt.callStartedAt
      ? Math.max(0, Math.floor((Date.now() - new Date(currentAppt.callStartedAt).getTime()) / 1000))
      : 0;
    const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const secs = String(elapsed % 60).padStart(2, '0');
    title.textContent = `${peer.fullName} • Consultation in progress (${mins}:${secs})`;
    subtitle.textContent = currentUser.role === 'patient' && !currentAppt.patientJoinedAt
      ? 'The doctor has started. Join now to enter the consultation.'
      : 'Consultation is in progress. This demo room does not transmit audio or video.';
    if (currentUser.role === 'doctor') endButton.style.display = 'inline-flex';
    if (currentUser.role === 'patient' && !currentAppt.patientJoinedAt) joinButton.style.display = 'inline-flex';
  } else if (stateLabel === 'Awaiting Prescription') {
    title.textContent = 'The call has ended';
    subtitle.textContent = currentUser.role === 'doctor'
      ? 'Complete and submit the prescription below to finish this consultation.'
      : 'The doctor is completing your prescription.';
  } else {
    title.textContent = stateLabel === 'Completed' ? 'Consultation completed' : `Consultation ${stateLabel.toLowerCase()}`;
    subtitle.textContent = currentAppt.decisionReason || currentAppt.slotLabel || '';
  }

  const isDoctor = currentUser.role === 'doctor';
  document.getElementById('doctor-notes-card').style.display = isDoctor ? 'block' : 'none';
  const rxCard = document.getElementById('consult-prescription-card');
  const showPrescription = isDoctor && ['InProgress', 'Awaiting Prescription'].includes(stateLabel);
  rxCard.style.display = showPrescription ? 'block' : 'none';
  if (showPrescription) {
    const ended = stateLabel === 'Awaiting Prescription';
    document.getElementById('prescription-state-note').textContent = ended
      ? 'The call has ended. Submit the prescription to complete this consultation.'
      : 'You can prepare the prescription during the call. Submission is enabled after you end the call.';
    document.getElementById('submit-rx-button').disabled = !ended;
  }

  const canViewHealthProfile = currentUser.role !== 'doctor'
    || ['Confirmed', 'InProgress', 'Awaiting Prescription'].includes(stateLabel);
  const profile = db.healthProfiles[currentAppt.patientId] || { allergies: [], conditions: [], activeMedications: [], bloodGroup: 'Unknown', reports: [] };
  const allergies = profile.allergies || [];
  const files = (currentAppt.attachedReports || []).map(item =>
    typeof item === 'string' ? item : item.name || item.fileName || ''
  ).filter(Boolean);
  document.getElementById('patient-health-summary').innerHTML = canViewHealthProfile ? `
    <div><strong>Patient:</strong> ${escapeHtml(patientUser.fullName)} • <strong>Blood:</strong> ${escapeHtml(profile.bloodGroup || 'Unknown')}</div>
    <div><strong>Allergies:</strong> ${allergies.length ? `<strong style="color:var(--danger);">${escapeHtml(allergies.join(', '))}</strong>` : 'None recorded'}</div>
    <div><strong>Conditions:</strong> ${escapeHtml((profile.conditions || []).join(', ') || 'None')}</div>
    <div><strong>Active medications:</strong> ${escapeHtml((profile.activeMedications || []).join(', ') || 'None recorded')}</div>
    <div><strong>Appointment attachments:</strong> ${escapeHtml(files.join(', ') || 'None attached')}</div>
  ` : `
    <div><strong>Patient:</strong> ${escapeHtml(patientUser.fullName)}</div>
    <div>Health profile and history are available after you accept this consultation request.</div>
  `;
  renderChat();
}

async function loadConsultationMedicalHistory() {
  const card = document.getElementById('doctor-medical-history-card');
  const box = document.getElementById('doctor-medical-history');
  card.style.display = 'block';
  if (!['Confirmed', 'InProgress', 'Awaiting Prescription'].includes(currentAppt.status)) {
    box.textContent = 'History is available after you accept this consultation request.';
    return;
  }

  box.textContent = 'Loading authorized medical history…';
  try {
    const history = await Store.getConsultationMedicalHistory(currentAppt.id);
    renderConsultationMedicalHistory(history);
  } catch (error) {
    box.innerHTML = `Could not load medical history. <button type="button" class="btn btn-soft btn-sm" onclick="loadConsultationMedicalHistory()">Retry</button>`;
    App.toast(`Could not load consultation medical history: ${error.message}`, 'error');
  }
}

function renderConsultationMedicalHistory(history) {
  const box = document.getElementById('doctor-medical-history');
  consultationMedicalHistory = history;
  const profile = history.health_profile || {};
  const esc = escapeHtml;
  const itemList = (items, format, empty) => {
    const values = Array.isArray(items) ? items : [];
    return values.length
      ? `<ul style="padding-left:1.1rem; margin:0.2rem 0 0.75rem;">${values.map(format).map(value => `<li>${value}</li>`).join('')}</ul>`
      : `<p style="margin:0.2rem 0 0.75rem; color:var(--text-muted);">${esc(empty)}</p>`;
  };
  const historyDate = value => value ? Store.formatDate(value) : 'Date not recorded';

  box.innerHTML = `
    <div style="margin-bottom:0.7rem;"><strong>Patient:</strong> ${esc(history.patient && history.patient.full_name || patientUser.fullName)}</div>
    <div><strong>Blood group:</strong> ${esc(profile.blood_group || 'Not recorded')}</div>
    <strong>Allergies</strong>
    ${itemList(profile.allergies, item => esc(item), 'None recorded')}
    <strong>Chronic conditions</strong>
    ${itemList(profile.conditions, item => esc(item), 'None recorded')}
    <strong>Active medications</strong>
    ${itemList(profile.active_medications, item => esc(item), 'None recorded')}
    <strong>Medical records</strong>
    ${itemList(history.records, item => `${esc(item.title)} — ${esc(historyDate(item.record_date))}${item.legacy_reference ? ' (reference only)' : ''}`, 'No medical records saved')}
    <strong>Files attached to this consultation</strong>
    ${renderConsultationAttachments(history.attachments || [], currentAppt.attachedReports || [])}
    <strong>Prescription history</strong>
    ${itemList(history.prescriptions, item => {
      const medicines = (item.medicines || []).map(medicine => [
        medicine.name,
        medicine.dosage,
        medicine.duration
      ].filter(Boolean).join(' — ')).filter(Boolean);
      const tests = (item.tests || []).map(test => test.name).filter(Boolean);
      const details = [
        medicines.length ? `Medicines: ${medicines.join(', ')}` : '',
        tests.length ? `Tests: ${tests.join(', ')}` : '',
        item.advice ? `Advice: ${item.advice}` : ''
      ].filter(Boolean).join(' • ');
      return `<strong>${esc(item.diagnosis)}</strong> — ${esc(historyDate(item.issued_at))} (${esc(item.status)})${details ? `<br>${esc(details)}` : ''}`;
    }, 'No prescriptions recorded')}
    <strong>Previous consultations</strong>
    ${itemList(history.consultations, item => {
      return `${esc(historyDate(item.starts_at || item.created_at))} — ${esc(item.status)}${item.reason ? `: ${esc(item.reason)}` : ''}`;
    }, 'No prior consultations recorded')}
    <div style="font-size:0.75rem; color:var(--text-muted);">History retrieved ${esc(Store.formatDateTime(history.generated_at))}. Verify patient-reported details during the consultation.</div>
  `;
}

function renderConsultationAttachments(attachments, appointmentReports) {
  const esc = escapeHtml;
  if (!attachments.length) {
    const oldFileNames = appointmentReports
      .filter(item => typeof item === 'string')
      .map(item => item.trim())
      .filter(Boolean);
    if (oldFileNames.length) {
      return `<p style="margin:0.2rem 0 0.75rem; color:var(--text-muted);">
        This older request saved only file names (${oldFileNames.map(esc).join(', ')}), not the file contents. Ask the patient to upload the reports to their Health Profile and share them through Care Passport.
      </p>`;
    }
    return '<p style="margin:0.2rem 0 0.75rem; color:var(--text-muted);">No report files were attached to this consultation.</p>';
  }

  return `
    <ul style="padding-left:1.1rem; margin:0.2rem 0 0.75rem;">
      ${attachments.map(record => `
        <li style="margin-bottom:0.35rem;">
          ${esc(record.title || record.file_name)}
          ${record.storage_path ? `<button type="button" class="btn btn-soft btn-sm" style="margin-left:0.35rem;" onclick="openConsultationHealthRecord('${esc(record.id)}')">Open private file</button>` : '<span style="color:var(--text-muted);">File unavailable</span>'}
        </li>
      `).join('')}
    </ul>
    <p style="font-size:0.75rem; color:var(--text-muted); margin:0 0 0.75rem;">Files are available to you only while this assigned consultation is active. Care Passport sharing is managed separately by the patient.</p>
  `;
}

async function openConsultationHealthRecord(recordId) {
  const record = (consultationMedicalHistory && consultationMedicalHistory.attachments || [])
    .find(item => item.id === recordId);
  if (!record || !record.storage_path) return;
  const popup = window.open('about:blank', '_blank');
  if (!popup) {
    App.toast('Allow pop-ups to open this private report.', 'error');
    return;
  }
  popup.opener = null;
  try {
    popup.location = await Store.createSignedHealthRecordUrl(record.storage_path);
  } catch (error) {
    popup.close();
    App.toast(`Could not open consultation report: ${error.message}`, 'error');
  }
}

function renderChat() {
  const appt = Store.getDB().appointments.find(a => a.id === currentAppt.id);
  const box = document.getElementById('chat-messages');
  box.innerHTML = (appt.chat || []).map(message => `
    <div class="chat-msg ${message.sender}">
      <strong>${escapeHtml(message.name)}:</strong> ${escapeHtml(message.text)}
    </div>
  `).join('');
  box.scrollTop = box.scrollHeight;
}

async function sendChatMessage(event) {
  event.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text) return;
  const db = Store.getDB();
  const appt = db.appointments.find(a => a.id === currentAppt.id);
  if (!appt || ['Rejected', 'Cancelled', 'Completed'].includes(appt.status)) return;
  appt.chat = appt.chat || [];
  appt.chat.push({
    sender: currentUser.role,
    name: currentUser.role === 'doctor' ? currentUser.fullName.split(' ').slice(0, 2).join(' ') : currentUser.fullName.split(' ')[0],
    text,
    time: 'Now'
  });
  if (!await Store.saveDB(db)) return;
  input.value = '';
  renderChat();
}

async function startConsultation() {
  const db = Store.getDB();
  const appt = db.appointments.find(a => a.id === currentAppt.id);
  if (currentUser.role !== 'doctor' || !appt || appt.doctorId !== currentUser.id || appt.status !== 'Confirmed') {
    App.toast('Only the assigned doctor can start an accepted consultation.', 'error');
    return;
  }
  appt.status = 'InProgress';
  appt.callStartedAt = new Date().toISOString();
  if (!await Store.saveDB(db)) return;
  await Store.addAuditLog(`${currentUser.fullName} (${currentUser.id})`, 'START_CONSULTATION', `Appt #${appt.id}`, 'Doctor started the consultation.');
  renderConsultationRoom();
}

async function joinConsultation() {
  const db = Store.getDB();
  const appt = db.appointments.find(a => a.id === currentAppt.id);
  if (currentUser.role !== 'patient' || !appt || appt.patientId !== currentUser.id || appt.status !== 'InProgress') {
    App.toast('The patient can join only after the doctor starts the consultation.', 'error');
    return;
  }
  appt.patientJoinedAt = new Date().toISOString();
  if (!await Store.saveDB(db)) return;
  await Store.addAuditLog(`${currentUser.fullName} (${currentUser.id})`, 'JOIN_CONSULTATION', `Appt #${appt.id}`, 'Patient joined after the doctor started the consultation.');
  renderConsultationRoom();
}

async function endConsultation() {
  const appt = Store.getDB().appointments.find(a => a.id === currentAppt.id);
  if (currentUser.role !== 'doctor' || !appt || appt.doctorId !== currentUser.id || appt.status !== 'InProgress') {
    App.toast('Only the assigned doctor can end an active consultation.', 'error');
    return;
  }
  if (!confirm('End the call? You will need to submit the prescription on this page to complete the consultation.')) return;
  const db = Store.getDB();
  const latestAppt = db.appointments.find(a => a.id === currentAppt.id);
  latestAppt.status = 'Awaiting Prescription';
  latestAppt.callEndedAt = new Date().toISOString();
  latestAppt.clinicalNotes = document.getElementById('clinical-notes-input').value.trim();
  if (!await Store.saveDB(db)) return;
  await Store.addAuditLog(`${currentUser.fullName} (${currentUser.id})`, 'END_CONSULTATION', `Appt #${latestAppt.id}`, 'Call ended; prescription submission is required to complete the appointment.');
  renderConsultationRoom();
  document.getElementById('consult-prescription-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function saveClinicalNotes() {
  if (currentUser.role !== 'doctor') return;
  const db = Store.getDB();
  const appt = db.appointments.find(a => a.id === currentAppt.id);
  if (!appt || !['Confirmed', 'InProgress', 'Awaiting Prescription'].includes(appt.status)) {
    App.toast('Clinical notes cannot be changed for this appointment.', 'error');
    return;
  }
  appt.clinicalNotes = document.getElementById('clinical-notes-input').value.trim();
  if (!await Store.saveDB(db)) return;
  App.toast('Clinical notes saved.', 'success');
}

async function triggerEmergencyEscalation() {
  if (!confirm('Advise the patient to call Emergency Care (999)?')) return;
  document.getElementById('emergency-alert-box').style.display = 'flex';
  await Store.addAuditLog(`${currentUser.fullName} (${currentUser.id})`, 'EMERGENCY_999_ESCALATION', `Appt #${currentAppt.id}`, 'Displayed urgent 999 / nearest hospital emergency advisory.');
  App.toast('999 emergency advisory displayed and logged.', 'error');
}

function populateConsultMedicineSelect() {
  const db = Store.getDB();
  const medicineSelect = document.getElementById('rx-medicine');
  medicineSelect.innerHTML = '<option value="">Choose a medicine</option>' + db.medicineCatalog.map(m =>
    `<option value="${escapeHtml(m.id)}">${escapeHtml(m.category ? `${m.category} — ` : '')}${escapeHtml(m.brand)} (${escapeHtml(m.generic)})${m.isControlled ? ' [CONTROLLED — BLOCKED]' : ''}</option>`
  ).join('') + '<option value="__custom__">Other / custom non-controlled medicine</option>';

  const testSelect = document.getElementById('rx-test');
  testSelect.innerHTML = '<option value="">Choose a test</option>' + db.diagnosticTestCatalog.map(test =>
    `<option value="${escapeHtml(test.id)}">${escapeHtml(test.category ? `${test.category} — ` : '')}${escapeHtml(test.name)}</option>`
  ).join('') + '<option value="__custom__">Other / custom test</option>';
}

function toggleCustomMedicineFields() {
  const custom = document.getElementById('rx-medicine').value === '__custom__';
  document.getElementById('rx-custom-medicine-fields').style.display = custom ? 'block' : 'none';
}

function selectConsultTest() {
  const select = document.getElementById('rx-test');
  const custom = select.value === '__custom__';
  document.getElementById('rx-custom-test-fields').style.display = custom ? 'block' : 'none';
  const test = Store.getDB().diagnosticTestCatalog.find(item => item.id === select.value);
  document.getElementById('rx-test-preparation').value = test ? test.preparation : '';
}

function loadPrescriptionDraft() {
  const draft = currentAppt.prescriptionDraft || {};
  document.getElementById('rx-diagnosis').value = draft.diagnosis || '';
  document.getElementById('rx-advice').value = draft.advice || '';
  rxItems = Array.isArray(draft.medicines) ? draft.medicines : [];
  rxTests = Array.isArray(draft.tests) ? draft.tests : [];
  renderConsultMedicines();
  renderConsultTests();
  ['rx-diagnosis', 'rx-advice', 'rx-custom-medicine-name', 'rx-custom-medicine-generic',
    'rx-custom-medicine-allergy', 'rx-dosage', 'rx-duration', 'rx-test-preparation', 'rx-custom-test-name'].forEach(id => {
    document.getElementById(id).addEventListener('input', savePrescriptionDraft);
  });
}

function savePrescriptionDraft() {
  if (currentUser.role !== 'doctor' || !currentAppt) return;
  const db = Store.getDB();
  const appt = db.appointments.find(a => a.id === currentAppt.id);
  if (!appt || !['InProgress', 'Awaiting Prescription'].includes(appt.status)) return;
  appt.prescriptionDraft = {
    diagnosis: document.getElementById('rx-diagnosis').value,
    advice: document.getElementById('rx-advice').value,
    medicines: rxItems,
    tests: rxTests
  };
  Store.saveDB(db);
}

function addConsultMedicine() {
  const db = Store.getDB();
  const selectedMedicine = document.getElementById('rx-medicine').value;
  const custom = selectedMedicine === '__custom__';
  const catalogMedicine = db.medicineCatalog.find(m => m.id === selectedMedicine);
  const medicine = custom ? {
    brand: document.getElementById('rx-custom-medicine-name').value.trim(),
    generic: document.getElementById('rx-custom-medicine-generic').value.trim(),
    allergyTag: document.getElementById('rx-custom-medicine-allergy').value.trim(),
    isControlled: false
  } : catalogMedicine;
  if (!medicine) {
    App.toast('Select a catalog medicine or choose a custom entry.', 'error');
    return;
  }
  if (!medicine.brand) {
    App.toast('Enter the custom medicine name.', 'error');
    return;
  }
  if (medicine.isControlled) {
    App.toast('Controlled medicines cannot be prescribed through this service.', 'error');
    return;
  }
  if (custom && isKnownControlledMedicine(db.medicineCatalog, medicine)) {
    App.toast('This medicine is listed as controlled and cannot be prescribed through this service.', 'error');
    return;
  }
  const allergyConflict = Boolean(medicine.allergyTag && patientAllergies.some(
    allergy => allergy.toLowerCase() === medicine.allergyTag.toLowerCase()
  ));
  if (allergyConflict && !confirm(`The patient has a recorded ${medicine.allergyTag} allergy. Add this medicine only if clinically appropriate; a written justification will be required.`)) return;

  const dosage = document.getElementById('rx-dosage').value.trim();
  const duration = document.getElementById('rx-duration').value.trim();
  if (!dosage || !duration) {
    App.toast('Enter dosage and duration before adding a medicine.', 'error');
    return;
  }
  rxItems.push({
    name: medicine.brand,
    generic: medicine.generic,
    dosage,
    instruction: document.getElementById('rx-instruction').value,
    duration,
    allergyConflict
  });
  if (custom) {
    document.getElementById('rx-custom-medicine-name').value = '';
    document.getElementById('rx-custom-medicine-generic').value = '';
    document.getElementById('rx-custom-medicine-allergy').value = '';
    document.getElementById('rx-medicine').value = '';
    toggleCustomMedicineFields();
  }
  document.getElementById('rx-dosage').value = '';
  document.getElementById('rx-duration').value = '';
  renderConsultMedicines();
  savePrescriptionDraft();
}

function isKnownControlledMedicine(catalog, medicine) {
  const supplied = [medicine.brand, medicine.generic].filter(Boolean).map(value => value.toLowerCase().trim());
  return catalog.some(item => item.isControlled &&
    [item.brand, item.generic].some(value =>
      supplied.some(name => name.includes(value.toLowerCase().trim()))));
}

function removeConsultMedicine(index) {
  rxItems.splice(index, 1);
  renderConsultMedicines();
  savePrescriptionDraft();
}

function renderConsultMedicines() {
  const list = document.getElementById('consult-rx-medicines');
  list.innerHTML = rxItems.map((item, index) => `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; border:1px solid var(--border-color); border-radius:var(--radius-md); padding:0.6rem;">
      <div><strong>${escapeHtml(item.name)}</strong><div style="font-size:0.83rem;">${escapeHtml(item.dosage)} • ${escapeHtml(item.instruction)} • ${escapeHtml(item.duration)}${item.allergyConflict ? ' • Allergy override' : ''}</div></div>
      <button type="button" class="btn btn-outline btn-sm" onclick="removeConsultMedicine(${index})">Remove</button>
    </div>
  `).join('');
  const hasConflict = rxItems.some(item => item.allergyConflict);
  document.getElementById('consult-allergy-override').style.display = hasConflict ? 'block' : 'none';
  if (!hasConflict) document.getElementById('rx-override-reason').value = '';
}

function addConsultTest() {
  const db = Store.getDB();
  const selectedTest = document.getElementById('rx-test').value;
  const custom = selectedTest === '__custom__';
  const catalogTest = db.diagnosticTestCatalog.find(test => test.id === selectedTest);
  const name = custom
    ? document.getElementById('rx-custom-test-name').value.trim()
    : catalogTest && catalogTest.name;
  if (!name) {
    App.toast('Select a catalog test or enter a custom test name.', 'error');
    return;
  }
  rxTests.push({
    name,
    category: catalogTest ? catalogTest.category : 'Other',
    preparation: document.getElementById('rx-test-preparation').value.trim()
  });
  document.getElementById('rx-test').value = '';
  document.getElementById('rx-test-preparation').value = '';
  document.getElementById('rx-custom-test-name').value = '';
  selectConsultTest();
  renderConsultTests();
  savePrescriptionDraft();
}

function removeConsultTest(index) {
  rxTests.splice(index, 1);
  renderConsultTests();
  savePrescriptionDraft();
}

function renderConsultTests() {
  const list = document.getElementById('consult-rx-tests');
  list.innerHTML = rxTests.map((test, index) => `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; border:1px solid var(--border-color); border-radius:var(--radius-md); padding:0.6rem;">
      <div><strong>${escapeHtml(test.name)}</strong>${test.preparation ? `<div style="font-size:0.83rem;">${escapeHtml(test.preparation)}</div>` : ''}</div>
      <button type="button" class="btn btn-outline btn-sm" onclick="removeConsultTest(${index})">Remove</button>
    </div>
  `).join('');
}

async function submitConsultPrescription(event) {
  event.preventDefault();
  const db = Store.getDB();
  const appt = db.appointments.find(a => a.id === currentAppt.id);
  if (currentUser.role !== 'doctor' || !appt || appt.doctorId !== currentUser.id || appt.status !== 'Awaiting Prescription') {
    App.toast('End the consultation before submitting its prescription.', 'error');
    return;
  }
  if (!rxItems.length && !rxTests.length) {
    App.toast('Add at least one medicine or medical test before submitting.', 'error');
    return;
  }
  const diagnosis = document.getElementById('rx-diagnosis').value.trim();
  const advice = document.getElementById('rx-advice').value.trim();
  const overrideReason = document.getElementById('rx-override-reason').value.trim();
  if (!diagnosis || !advice) {
    App.toast('Diagnosis and clinical advice are required.', 'error');
    return;
  }
  if (rxItems.some(item => item.allergyConflict) && !overrideReason) {
    App.toast('Provide a justification for the allergy override.', 'error');
    return;
  }
  if (!confirm('Submit the signed prescription and complete this consultation?')) return;

  let version = 1;
  db.prescriptions.forEach(previous => {
    if (previous.appointmentId === appt.id && previous.status === 'Active') {
      previous.status = 'Superseded';
      version = Math.max(version, previous.version + 1);
    }
  });
  const now = new Date();
  const rxNo = `RX-${now.getFullYear()}-${String(Math.floor(1000 + Math.random() * 9000))}`;
  const verificationCode = `CODE-${Math.floor(1000 + Math.random() * 9000)}`;
  const age = Store.calculateAge(patientUser.dob);
  const shortGender = patientUser.gender === 'Female' ? 'F' : patientUser.gender === 'Male' ? 'M' : '';
  const issuedAt = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dhaka' });
  const prescription = {
    rxNo,
    verificationCode,
    appointmentId: appt.id,
    patientId: patientUser.id,
    patientName: patientUser.fullName,
    patientAgeGender: `${age === null ? 'Unknown' : age}${shortGender ? `, ${shortGender}` : ''}`,
    doctorId: doctorUser.id,
    doctorName: doctorUser.fullName,
    bmdcNo: doctorUser.bmdcNo,
    diagnosis,
    medicines: rxItems,
    tests: rxTests,
    advice,
    allergyOverrideReason: overrideReason,
    issuedAt,
    version,
    status: 'Active'
  };
  db.prescriptions.unshift(prescription);
  Store.addPrescriptionToMedicineCorner(db, prescription);
  appt.status = 'Completed';
  delete appt.prescriptionDraft;
  if (!await Store.saveDB(db)) return;
  const issuedPrescription = Store.getDB().prescriptions.find(item =>
    item.appointmentId === appt.id && item.status === 'Active'
  );
  if (!issuedPrescription) {
    App.toast('The database completed the consultation but did not return its prescription. Refresh the page and check the record.', 'error');
    return;
  }
  await Store.addAuditLog(
    `${doctorUser.fullName} (${doctorUser.id})`,
    'ISSUE_E_PRESCRIPTION',
    `${issuedPrescription.rxNo} (${issuedPrescription.verificationCode})`,
    `Issued Version ${issuedPrescription.version} prescription for ${patientUser.fullName}.${overrideReason ? ' Allergy override: ' + overrideReason : ''}`
  );
  renderConsultationRoom();
  App.toast(`Prescription ${issuedPrescription.rxNo} submitted. Consultation completed.`, 'success');
}
