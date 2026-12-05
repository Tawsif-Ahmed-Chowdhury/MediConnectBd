document.addEventListener('DOMContentLoaded', async () => {
  await Store.ready;
  const patient = App.requireAuth(['patient']);
  if (!patient) return;

  App.initNavigation('medicine-report');
  App.renderFooter();

  const db = Store.getDB();
  const before = (db.medicineCorner || []).length;
  db.medicineCorner = db.medicineCorner || [];
  db.prescriptions
    .filter(rx => rx.patientId === patient.id && rx.status === 'Active')
    .forEach(rx => Store.addPrescriptionToMedicineCorner(db, rx));
  if (db.medicineCorner.length !== before && !await Store.saveDB(db)) return;

  renderMedicineReport(patient, db);
});

function reportHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function renderMedicineReport(patient, db) {
  const medicines = db.medicineCorner.filter(medicine =>
    medicine.patientId === patient.id && medicine.active !== false
  );
  const preparedDate = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Dhaka'
  }).format(new Date());
  document.getElementById('report-patient-name').textContent = patient.fullName;
  document.getElementById('report-date').textContent = `${preparedDate} (Bangladesh time)`;

  const empty = medicines.length === 0;
  document.getElementById('report-empty-state').style.display = empty ? 'block' : 'none';
  document.getElementById('report-medicine-table').style.display = empty ? 'none' : 'table';
  document.getElementById('print-report-button').disabled = empty;
  document.getElementById('report-medicine-rows').innerHTML = medicines.map(medicine => {
    const times = !medicine.scheduleConfirmed
      ? 'Not confirmed by patient'
      : (medicine.intakeTimes || []).map(dose => `${dose.time} (${Number(dose.units || 1)} unit${Number(dose.units || 1) === 1 ? '' : 's'})`).join(', ') || 'Not entered';
    const listedFrom = medicine.source === 'prescription'
      ? `Online prescription${medicine.sourcePrescriptionNo ? ` • ${medicine.sourcePrescriptionNo}` : ''}`
      : medicine.source === 'external-prescription' ? 'Uploaded prescription (OCR; patient reviewed)' : 'Added by patient';
    return `
      <tr>
        <td>
          <strong>${reportHtml(medicine.name)}</strong>
          ${medicine.generic ? `<div class="report-secondary">${reportHtml(medicine.generic)}</div>` : ''}
          <div class="report-secondary">Dose: ${reportHtml(medicine.dosage || 'Not specified')}</div>
        </td>
        <td>${reportHtml(times)}</td>
        <td>${reportHtml(medicine.instruction || '—')}</td>
        <td>${reportHtml(medicine.duration || '—')}</td>
        <td>${reportHtml(listedFrom)}</td>
      </tr>
    `;
  }).join('');
}
