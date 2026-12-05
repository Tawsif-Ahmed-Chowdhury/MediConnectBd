let patientUser = null;
let externalPrescriptionFile = null;
let externalPrescriptionPreviewUrl = null;
let tesseractLoadPromise = null;

document.addEventListener('DOMContentLoaded', async () => {
  await Store.ready;
  patientUser = App.requireAuth(['patient']);
  if (!patientUser) return;

  App.initNavigation('medicine-corner');
  App.renderFooter();

  const db = Store.getDB();
  const before = (db.medicineCorner || []).length;
  db.medicineCorner = db.medicineCorner || [];
  db.prescriptions
    .filter(rx => rx.patientId === patientUser.id && rx.status === 'Active')
    .forEach(rx => Store.addPrescriptionToMedicineCorner(db, rx));
  if (db.medicineCorner.length !== before && !await Store.saveDB(db)) return;

  renderNotificationPermission();
  renderMedicineList();
  initializeExternalPrescriptionImport();
  checkMedicineReminders();
  window.addEventListener('storage', () => {
    renderMedicineList();
  });
});

function initializeExternalPrescriptionImport() {
  const fileInput = document.getElementById('external-prescription-image');
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    const status = document.getElementById('external-prescription-status');
    const scanButton = document.getElementById('scan-prescription-button');
    const results = document.getElementById('external-prescription-results');
    results.hidden = true;
    document.getElementById('external-prescription-candidates').innerHTML = '';
    document.getElementById('external-prescription-ocr-text').value = '';
    document.getElementById('add-external-prescription-medicines').disabled = true;
    externalPrescriptionFile = null;
    scanButton.disabled = true;

    if (externalPrescriptionPreviewUrl) URL.revokeObjectURL(externalPrescriptionPreviewUrl);
    externalPrescriptionPreviewUrl = null;
    document.getElementById('external-prescription-preview-wrap').hidden = true;

    if (!file) {
      status.textContent = '';
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      status.textContent = 'Choose a JPEG, PNG, or WebP image.';
      fileInput.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      status.textContent = 'This image is larger than 10 MB. Choose a smaller image.';
      fileInput.value = '';
      return;
    }

    externalPrescriptionFile = file;
    externalPrescriptionPreviewUrl = URL.createObjectURL(file);
    document.getElementById('external-prescription-preview').src = externalPrescriptionPreviewUrl;
    document.getElementById('external-prescription-preview-wrap').hidden = false;
    scanButton.disabled = false;
    status.textContent = 'Image ready. Select “Read prescription” to run on-device OCR.';
  });
}

function loadTesseractLibrary() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractLoadPromise) return tesseractLoadPromise;

  tesseractLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else {
        script.remove();
        tesseractLoadPromise = null;
        reject(new Error('The OCR engine loaded without its browser API.'));
      }
    };
    script.onerror = () => {
      script.remove();
      tesseractLoadPromise = null;
      reject(new Error('Could not download the OCR engine. Check your connection and try again.'));
    };
    document.head.appendChild(script);
  });
  return tesseractLoadPromise;
}

async function scanExternalPrescription() {
  const status = document.getElementById('external-prescription-status');
  const scanButton = document.getElementById('scan-prescription-button');
  if (!externalPrescriptionFile) {
    status.textContent = 'Choose a prescription image first.';
    return;
  }

  const file = externalPrescriptionFile;
  const fileInput = document.getElementById('external-prescription-image');
  scanButton.disabled = true;
  fileInput.disabled = true;
  document.getElementById('external-prescription-results').hidden = true;
  status.textContent = 'Loading the on-device OCR engine and language data…';
  let worker = null;
  try {
    const Tesseract = await loadTesseractLibrary();
    worker = await Tesseract.createWorker(['eng', 'ben'], 1, {
      logger: progress => {
        if (progress.status === 'recognizing text') {
          status.textContent = `Reading prescription… ${Math.round((progress.progress || 0) * 100)}%`;
        } else if (progress.status) {
          status.textContent = `Preparing OCR: ${progress.status}…`;
        }
      }
    });
    const result = await worker.recognize(file);
    const text = String(result.data.text || '').trim();
    document.getElementById('external-prescription-ocr-text').value = text;
    renderExternalPrescriptionCandidates(text);
  } catch (error) {
    console.error('Prescription OCR failed:', error);
    status.textContent = `Could not read this image: ${error.message || 'OCR failed.'} Try a clearer image or add the medicines manually.`;
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch (error) {
        console.error('Could not stop the prescription OCR worker:', error);
      }
    }
    fileInput.disabled = false;
    scanButton.disabled = !externalPrescriptionFile;
  }
}

function parseExternalPrescriptionLine(line) {
  const normalized = line.replace(/^[\s•·*-]+/, '').replace(/^\d+[.)]\s*/, '').trim();
  const doseMatch = normalized.match(/(?:^|\s)((?:\d+(?:\.\d+)?\s*[+-]\s*){1,2}\d+(?:\.\d+)?)(?=\s|$)/);
  const name = doseMatch
    ? normalized.slice(0, doseMatch.index).trim() || normalized
    : normalized;
  const dosage = doseMatch ? doseMatch[1].replace(/\s+/g, '') : '';
  const suggested = /\b(?:tab(?:let)?|cap(?:sule)?|syp|syr(?:up)?|inj(?:ection)?|drops?|cream|ointment|mg|mcg|ml|iu)\b/i.test(normalized) || Boolean(doseMatch);
  return { name: name.slice(0, 120), dosage: dosage.slice(0, 80), raw: normalized.slice(0, 240), suggested };
}

function renderExternalPrescriptionCandidates(text) {
  const results = document.getElementById('external-prescription-results');
  const status = document.getElementById('external-prescription-status');
  const candidatesContainer = document.getElementById('external-prescription-candidates');
  const lines = text.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length >= 3);
  const candidates = lines.slice(0, 50).map(parseExternalPrescriptionLine);

  results.hidden = false;
  if (!candidates.length) {
    candidatesContainer.innerHTML = '<p class="external-prescription-empty">No readable text was found. Try a sharper, well-lit image or add the medicines manually.</p>';
    status.textContent = 'OCR finished, but no usable text lines were detected.';
    return;
  }

  candidatesContainer.innerHTML = candidates.map((candidate, index) => `
    <article class="external-prescription-candidate" data-candidate-index="${index}">
      <label class="external-prescription-select">
        <input type="checkbox" class="external-prescription-checkbox" ${candidate.suggested ? 'checked' : ''} />
        <span>${candidate.suggested ? 'Possible medicine line — verify' : 'Review this OCR line'}</span>
      </label>
      <div class="external-prescription-raw">Recognized: ${medicineHtml(candidate.raw)}</div>
      <div class="grid-2 external-prescription-fields">
        <label class="form-group">
          <span class="form-label">Medicine name</span>
          <input class="form-control external-prescription-name" maxlength="120" value="${medicineHtml(candidate.name)}" />
        </label>
        <label class="form-group">
          <span class="form-label">Dose instructions (as written)</span>
          <input class="form-control external-prescription-dosage" maxlength="80" value="${medicineHtml(candidate.dosage)}" placeholder="Leave blank if unclear" />
        </label>
      </div>
    </article>
  `).join('');
  candidatesContainer.querySelectorAll('.external-prescription-checkbox').forEach(checkbox => {
    checkbox.addEventListener('change', updateExternalPrescriptionAddButton);
  });
  updateExternalPrescriptionAddButton();
  status.textContent = `${lines.length > 50 ? 'Showing the first 50 of ' : ''}${candidates.length} OCR text line(s). Review selected lines before adding.`;
}

function updateExternalPrescriptionAddButton() {
  const hasSelection = Array.from(document.querySelectorAll('.external-prescription-checkbox'))
    .some(checkbox => checkbox.checked);
  document.getElementById('add-external-prescription-medicines').disabled = !hasSelection;
}

async function addSelectedExternalPrescriptionMedicines() {
  const selected = Array.from(document.querySelectorAll('.external-prescription-candidate'))
    .filter(card => card.querySelector('.external-prescription-checkbox').checked)
    .map(card => ({
      name: card.querySelector('.external-prescription-name').value.trim(),
      dosage: card.querySelector('.external-prescription-dosage').value.trim()
    }));
  if (!selected.length || selected.some(medicine => !medicine.name)) {
    App.toast('Select at least one line and provide a medicine name for each selected item.', 'error');
    return;
  }

  const db = Store.getDB();
  db.medicineCorner = db.medicineCorner || [];
  selected.reverse().forEach((medicine, index) => {
    db.medicineCorner.unshift({
      id: Store.createId(),
      patientId: patientUser.id,
      name: medicine.name,
      generic: '',
      dosage: medicine.dosage,
      instruction: '',
      duration: '',
      source: 'external-prescription',
      active: true,
      stockQuantity: 0,
      intakeTimes: [],
      scheduleConfirmed: false,
      doseLog: {},
      remindersSent: [],
      createdAt: new Date().toISOString()
    });
  });
  if (!await Store.saveDB(db)) return;
  clearExternalPrescriptionImport();
  renderMedicineList();
  App.toast(`${selected.length} medicine(s) added. Confirm intake times and update stock before tracking doses.`, 'success');
}

function clearExternalPrescriptionImport() {
  const fileInput = document.getElementById('external-prescription-image');
  fileInput.value = '';
  externalPrescriptionFile = null;
  if (externalPrescriptionPreviewUrl) URL.revokeObjectURL(externalPrescriptionPreviewUrl);
  externalPrescriptionPreviewUrl = null;
  document.getElementById('external-prescription-preview-wrap').hidden = true;
  document.getElementById('external-prescription-results').hidden = true;
  document.getElementById('external-prescription-status').textContent = '';
  document.getElementById('scan-prescription-button').disabled = true;
  document.getElementById('add-external-prescription-medicines').disabled = true;
}

function dhakaDateTime(date = new Date()) {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const timeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const part = (parts, type) => parts.find(item => item.type === type).value;
  return {
    date: `${part(dateParts, 'year')}-${part(dateParts, 'month')}-${part(dateParts, 'day')}`,
    minutes: Number(part(timeParts, 'hour')) * 60 + Number(part(timeParts, 'minute'))
  };
}

function parseMedicineTimes(value) {
  const times = value.split(',').map(time => time.trim()).filter(Boolean);
  if (!times.length || times.some(time => !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return null;
  return Array.from(new Set(times)).sort().map(time => ({ time, units: 1 }));
}

function medicineHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function patientMedicines(db = Store.getDB()) {
  return db.medicineCorner.filter(medicine => medicine.patientId === patientUser.id);
}

function dailyUnits(medicine) {
  return (medicine.intakeTimes || []).reduce((total, dose) => total + Number(dose.units || 1), 0);
}

function remainingDays(medicine) {
  const perDay = dailyUnits(medicine);
  return medicine.scheduleConfirmed && perDay > 0 && Number(medicine.stockQuantity) > 0
    ? Number(medicine.stockQuantity) / perDay
    : null;
}

function renderNotificationPermission() {
  const button = document.getElementById('notification-permission');
  if (!('Notification' in window)) {
    button.textContent = 'In-page Reminders Only';
    button.disabled = true;
    return;
  }
  if (Notification.permission === 'granted') {
    button.textContent = 'Browser Reminders Enabled';
    button.disabled = true;
  } else if (Notification.permission === 'denied') {
    button.textContent = 'Browser Reminders Blocked';
    button.disabled = true;
  }
}

async function enableMedicineNotifications() {
  if (!('Notification' in window)) {
    App.toast('Browser notifications are not supported here. Keep this page open for in-page reminders.', 'error');
    return;
  }
  const permission = await Notification.requestPermission();
  renderNotificationPermission();
  if (permission === 'granted') {
    App.toast('Medicine reminders are enabled for this browser.', 'success');
    checkMedicineReminders();
  } else {
    App.toast('Notification permission was not granted. In-page reminders will still appear while this page is open.', 'error');
  }
}

function checkMedicineReminders() {
  if (patientUser) App.checkMedicineReminders(patientUser);
  renderAlerts();
}

function renderAlerts() {
  const alerts = document.getElementById('medicine-alerts');
  const medicines = patientMedicines();
  const messages = [];
  medicines.forEach(medicine => {
    if (medicine.active === false) return;
    if (!(medicine.intakeTimes || []).length) {
      messages.push({
        type: 'warning',
        text: `${medicine.name}: add intake times to enable dose reminders.`
      });
      return;
    }
    if (!medicine.scheduleConfirmed) {
      messages.push({
        type: 'warning',
        text: `${medicine.name}: confirm the suggested intake times before reminders and dose tracking begin.`
      });
      return;
    }
    const stock = Number(medicine.stockQuantity) || 0;
    const daysLeft = remainingDays(medicine);
    if (stock <= 0) {
      messages.push({ type: 'danger', text: `${medicine.name}: stock is empty. Update your current quantity.` });
    } else if (daysLeft !== null && daysLeft <= 2) {
      messages.push({
        type: 'warning',
        text: `${medicine.name}: approximately ${daysLeft.toFixed(1)} day(s) of stock remain. Update the quantity when you replenish it.`
      });
    }
  });

  alerts.innerHTML = messages.map(message => `
    <div class="medicine-alert ${message.type}" role="status">${medicineHtml(message.text)}</div>
  `).join('');
}

function renderMedicineList() {
  const medicines = patientMedicines();
  document.getElementById('medicine-count').textContent = `${medicines.length} medicine${medicines.length === 1 ? '' : 's'}`;
  const list = document.getElementById('medicine-list');
  if (!medicines.length) {
    list.innerHTML = `
      <div class="card" style="text-align:center; color:var(--text-secondary);">
        No medicines yet. Medicines from your active e-prescriptions will appear here automatically.
      </div>
    `;
    renderAlerts();
    return;
  }

  const today = dhakaDateTime().date;
  list.innerHTML = medicines.map(medicine => {
    const active = medicine.active !== false;
    const stock = Number(medicine.stockQuantity) || 0;
    const daysLeft = active && medicine.scheduleConfirmed ? remainingDays(medicine) : null;
    const source = medicine.source === 'prescription'
      ? `Doctor prescribed${medicine.sourcePrescriptionNo ? ` • ${medicine.sourcePrescriptionNo}` : ''}`
      : medicine.source === 'external-prescription' ? 'Added from uploaded prescription' : 'Added by you';
    const scheduleText = (medicine.intakeTimes || []).map(dose => dose.time).join(', ');
    const todayLog = (medicine.doseLog || {})[today] || {};
    const doseRows = !active
      ? '<div class="medicine-empty-schedule">Tracking stopped. No dose reminders or stock alerts are active.</div>'
      : medicine.scheduleConfirmed ? (medicine.intakeTimes || []).map(dose => {
      const taken = Boolean(todayLog[dose.time]);
      const insufficient = !taken && stock < Number(dose.units || 1);
      return `
        <label class="medicine-dose ${taken ? 'taken' : ''}">
          <input type="checkbox" ${taken ? 'checked' : ''} ${insufficient ? 'disabled' : ''}
            onchange="toggleMedicineDose('${medicineHtml(medicine.id)}', '${medicineHtml(dose.time)}', this.checked)" />
          <span><strong>${medicineHtml(dose.time)}</strong> — ${taken ? 'Taken' : insufficient ? 'Not enough stock' : 'Mark taken'}</span>
          <span class="badge ${taken ? 'badge-verified' : 'badge-neutral'}">${Number(dose.units || 1)} unit(s)</span>
        </label>
      `;
      }).join('') : '<div class="medicine-empty-schedule">Confirm intake times below before tracking doses.</div>';

    return `
      <article class="card medicine-card">
        <div class="medicine-card-heading">
          <div>
            <h3>${medicineHtml(medicine.name)}</h3>
            <div class="medicine-meta">${medicineHtml(medicine.generic || '')} ${medicine.instruction ? `• ${medicineHtml(medicine.instruction)}` : ''}</div>
          </div>
          <span class="badge ${!active ? 'badge-neutral' : medicine.source === 'prescription' ? 'badge-verified' : 'badge-neutral'}">${active ? medicineHtml(source) : 'Tracking stopped'}</span>
        </div>
        <div class="medicine-details">
          <span><strong>Dose:</strong> ${medicineHtml(medicine.dosage || 'Not specified')}</span>
          ${medicine.duration ? `<span><strong>Duration:</strong> ${medicineHtml(medicine.duration)}</span>` : ''}
          <span><strong>Stock:</strong> ${stock} unit(s)${daysLeft !== null ? ` • ~${daysLeft.toFixed(1)} day(s) left` : ''}</span>
        </div>
        <div class="medicine-dose-list">
          ${doseRows || '<div class="medicine-empty-schedule">No reminder times set yet.</div>'}
        </div>
        ${active ? `<div class="medicine-settings">
          <label class="medicine-setting">
            <span>Reminder times (24-hour, Dhaka)</span>
            <input id="times-${medicineHtml(medicine.id)}" class="form-control" value="${medicineHtml(scheduleText)}" placeholder="08:00, 20:00" />
          </label>
          <button type="button" class="btn btn-soft btn-sm" onclick="saveMedicineSchedule('${medicineHtml(medicine.id)}')">${medicine.scheduleConfirmed ? 'Save times' : 'Confirm times'}</button>
          <label class="medicine-setting">
            <span>Current stock remaining</span>
            <input id="stock-${medicineHtml(medicine.id)}" class="form-control" type="number" min="0" step="0.5" value="${stock}" />
          </label>
          <button type="button" class="btn btn-outline btn-sm" onclick="updateMedicineStock('${medicineHtml(medicine.id)}')">Update stock</button>
          <button type="button" class="btn btn-danger-outline btn-sm" onclick="setMedicineTracking('${medicineHtml(medicine.id)}', false)">Stop tracking</button>
        </div>` : `<button type="button" class="btn btn-soft btn-sm" onclick="setMedicineTracking('${medicineHtml(medicine.id)}', true)">Resume tracking</button>`}
      </article>
    `;
  }).join('');
  renderAlerts();
}

async function addPatientMedicine(event) {
  event.preventDefault();
  const name = document.getElementById('new-med-name').value.trim();
  const dosage = document.getElementById('new-med-dosage').value.trim();
  const parsedTimes = parseMedicineTimes(document.getElementById('new-med-times').value);
  const stockQuantity = Number(document.getElementById('new-med-stock').value);
  if (!name || !parsedTimes) {
    App.toast('Enter a medicine name and valid times such as 08:00, 20:00.', 'error');
    return;
  }
  if (!Number.isFinite(stockQuantity) || stockQuantity < 0) {
    App.toast('Enter a valid non-negative stock quantity.', 'error');
    return;
  }
  const inferredDoses = Store.deriveIntakeSchedule(dosage);
  if (inferredDoses.length && inferredDoses.length !== parsedTimes.length) {
    App.toast(`Dose instructions indicate ${inferredDoses.length} intake time(s). Enter the same number of times.`, 'error');
    return;
  }
  const intakeTimes = parsedTimes.map((dose, index) => ({
    time: dose.time,
    units: inferredDoses.length === parsedTimes.length ? inferredDoses[index].units : 1
  }));

  const db = Store.getDB();
  db.medicineCorner = db.medicineCorner || [];
  db.medicineCorner.unshift({
    id: Store.createId(),
    patientId: patientUser.id,
    name,
    generic: '',
    dosage,
    instruction: document.getElementById('new-med-instruction').value,
    duration: document.getElementById('new-med-duration').value.trim(),
    source: 'patient',
    active: true,
    stockQuantity,
    intakeTimes,
    scheduleConfirmed: true,
    doseLog: {},
    remindersSent: [],
    createdAt: new Date().toISOString()
  });
  if (!await Store.saveDB(db)) return;
  document.getElementById('add-medicine-form').reset();
  document.getElementById('new-med-stock').value = '0';
  renderMedicineList();
  checkMedicineReminders();
  App.toast(`${name} added to Medicine Corner.`, 'success');
}

async function saveMedicineSchedule(medicineId) {
  const timesInput = document.getElementById(`times-${medicineId}`);
  const parsed = parseMedicineTimes(timesInput.value);
  if (!parsed) {
    App.toast('Use valid 24-hour times separated by commas, such as 08:00, 20:00.', 'error');
    return;
  }
  const db = Store.getDB();
  const medicine = db.medicineCorner.find(item => item.id === medicineId && item.patientId === patientUser.id);
  if (!medicine || medicine.active === false) {
    App.toast('Medicine record not found.', 'error');
    return;
  }
  const inferredDoses = Store.deriveIntakeSchedule(medicine.dosage);
  if (inferredDoses.length && inferredDoses.length !== parsed.length) {
    App.toast(`Dose instructions indicate ${inferredDoses.length} intake time(s). Enter the same number of times.`, 'error');
    return;
  }
  const previous = medicine.intakeTimes || [];
  medicine.intakeTimes = parsed.map(dose => {
    const match = previous.find(item => item.time === dose.time);
    return { time: dose.time, units: match ? Number(match.units || 1) : 1 };
  });
  medicine.scheduleConfirmed = true;
  medicine.remindersSent = [];
  if (!await Store.saveDB(db)) return;
  renderMedicineList();
  checkMedicineReminders();
  App.toast('Reminder times saved.', 'success');
}

async function updateMedicineStock(medicineId) {
  const input = document.getElementById(`stock-${medicineId}`);
  const stockQuantity = Number(input.value);
  if (!Number.isFinite(stockQuantity) || stockQuantity < 0) {
    App.toast('Enter a valid non-negative stock quantity.', 'error');
    return;
  }
  const db = Store.getDB();
  const medicine = db.medicineCorner.find(item => item.id === medicineId && item.patientId === patientUser.id);
  if (!medicine || medicine.active === false) {
    App.toast('Medicine record not found.', 'error');
    return;
  }
  medicine.stockQuantity = stockQuantity;
  const daysLeft = remainingDays(medicine);
  if (daysLeft === null || daysLeft > 2) delete medicine.lowStockAlertDate;
  else medicine.lowStockAlertDate = dhakaDateTime().date;
  if (stockQuantity > 0) delete medicine.outOfStockAlertDate;
  if (!await Store.saveDB(db)) return;
  renderMedicineList();
  checkMedicineReminders();
  App.toast(`${medicine.name} stock updated to ${stockQuantity}.`, 'success');
}

async function toggleMedicineDose(medicineId, time, taken) {
  const db = Store.getDB();
  const medicine = db.medicineCorner.find(item => item.id === medicineId && item.patientId === patientUser.id);
  const dose = medicine && (medicine.intakeTimes || []).find(item => item.time === time);
  if (!medicine || medicine.active === false || !dose) {
    App.toast('Dose record not found.', 'error');
    renderMedicineList();
    return;
  }
  const today = dhakaDateTime().date;
  medicine.doseLog = medicine.doseLog || {};
  medicine.doseLog[today] = medicine.doseLog[today] || {};
  const existing = medicine.doseLog[today][time];
  if (taken && !existing) {
    const units = Number(dose.units || 1);
    if (Number(medicine.stockQuantity) < units) {
      App.toast('There is not enough stock to record this dose.', 'error');
      renderMedicineList();
      return;
    }
    medicine.stockQuantity = Number(medicine.stockQuantity) - units;
    medicine.doseLog[today][time] = { takenAt: new Date().toISOString() };
  } else if (!taken && existing) {
    medicine.stockQuantity = Number(medicine.stockQuantity) + Number(dose.units || 1);
    delete medicine.doseLog[today][time];
  }
  if (!await Store.saveDB(db)) return;
  renderMedicineList();
  checkMedicineReminders();
}

async function setMedicineTracking(medicineId, active) {
  const db = Store.getDB();
  const medicine = db.medicineCorner.find(item => item.id === medicineId && item.patientId === patientUser.id);
  if (!medicine) {
    App.toast('Medicine record not found.', 'error');
    return;
  }
  if (!active && !confirm(`Stop reminders and stock alerts for ${medicine.name}?`)) return;
  medicine.active = active;
  if (!await Store.saveDB(db)) return;
  renderMedicineList();
  if (active) checkMedicineReminders();
  App.toast(active ? `${medicine.name} tracking resumed.` : `${medicine.name} tracking stopped.`, 'success');
}
