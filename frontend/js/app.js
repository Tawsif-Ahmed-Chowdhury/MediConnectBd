/**
 * MediConnect BD - Shared UI Components, Auth Guards, Toasts & Utilities
 */

const App = {
  medicineReminderInterval: null,
  medicineReminderUserId: null,
  activePage: null,
  realtimeListenerAttached: false,

  initNavigation(activePage) {
    this.activePage = activePage;
    if (!this.realtimeListenerAttached) {
      window.addEventListener('mediconnect:updated', () => this.refreshVisiblePage());
      this.realtimeListenerAttached = true;
    }
    const user = Store.getSession();
    const safe = value => this.escapeHtml(value);
    if (user && user.role === 'patient') this.startMedicineReminderService(user);
    const navContainer = document.getElementById('app-navbar');
    if (!navContainer) return;

    let linksHtml = '';
    let rightHtml = '';

    if (!user) {
      linksHtml = `
        <a href="index.html" class="${activePage === 'doctors' ? 'active' : ''}">Find Doctors</a>
        <a href="verify.html" class="${activePage === 'verify' ? 'active' : ''}">Verify Rx</a>
      `;
      rightHtml = `
        <a href="login.html" class="btn btn-primary btn-sm">Log In / Sign Up</a>
      `;
    } else if (user.role === 'patient') {
      linksHtml = `
        <a href="index.html" class="${activePage === 'doctors' ? 'active' : ''}">Find Doctors</a>
        <a href="verify.html" class="${activePage === 'verify' ? 'active' : ''}">My Prescriptions</a>
        <a href="profile.html" class="${activePage === 'profile' ? 'active' : ''}">Health Profile</a>
        <a href="medicine-corner.html" class="${['medicine-corner', 'medicine-report'].includes(activePage) ? 'active' : ''}">Medicine Corner</a>
      `;
      const shortName = user.fullName.split(' ')[0] + ' ' + (user.fullName.split(' ')[1]?.[0] || '') + '.';
      rightHtml = `
        <span class="user-pill" title="Status: ${safe(user.status)}">● ${safe(shortName)}</span>
        <button onclick="App.logout()" class="btn btn-outline btn-sm">Logout</button>
      `;
    } else if (user.role === 'doctor') {
      const db = Store.getDB();
      const activeAppt = db.appointments.find(a =>
        a.doctorId === user.id && !['Cancelled', 'Rejected', 'Completed'].includes(a.status)
      );
      linksHtml = `
        <a href="schedule.html" class="${activePage === 'schedule' ? 'active' : ''}">My Schedule</a>
        ${activeAppt ? `<a href="consult.html?id=${activeAppt.id}" class="${activePage === 'consult' ? 'active' : ''}">Consultation Room</a>` : ''}
        <a href="passport.html" class="${activePage === 'passport' ? 'active' : ''}">Care Passport</a>
        <a href="verify.html" class="${activePage === 'verify' ? 'active' : ''}">Verify Rx</a>
      `;
      rightHtml = `
        <span class="user-pill">🩺 ${safe(user.fullName)}</span>
        <button onclick="App.logout()" class="btn btn-outline btn-sm">Logout</button>
      `;
    } else if (user.role === 'admin') {
      linksHtml = `
        <a href="admin.html" class="${activePage === 'admin' ? 'active' : ''}">Admin Dashboard</a>
        <a href="index.html" class="${activePage === 'doctors' ? 'active' : ''}">Public Directory</a>
        <a href="verify.html" class="${activePage === 'verify' ? 'active' : ''}">Verify Rx</a>
      `;
      rightHtml = `
        <span class="user-pill">🛡️ ${safe(user.fullName)}</span>
        <button onclick="App.logout()" class="btn btn-outline btn-sm">Logout</button>
      `;
    }

    navContainer.innerHTML = `
      <a href="index.html" class="brand">
        <span class="brand-icon">+</span>
        <span>MediConnect BD</span>
      </a>
      <nav class="nav-links">${linksHtml}</nav>
      <div class="nav-actions">${rightHtml}</div>
    `;
  },

  requireAuth(allowedRoles = []) {
    const user = Store.getSession();
    if (!user) {
      window.location.href = 'login.html?redirect=' + encodeURIComponent(window.location.pathname.split('/').pop() + window.location.search);
      return null;
    }
    if (user.status === 'Suspended' || user.status === 'Rejected') {
      alert(`Your account has been ${user.status.toLowerCase()} by MediConnect BD Administration.`);
      this.logout();
      return null;
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
      this.toast('Access denied for your account role.', 'error');
      setTimeout(() => {
        if (user.role === 'doctor') window.location.href = 'schedule.html';
        else if (user.role === 'admin') window.location.href = 'admin.html';
        else window.location.href = 'index.html';
      }, 900);
      return null;
    }
    return user;
  },

  logout() {
    Store.signOut().then(() => {
      window.location.href = 'login.html';
    }).catch(error => {
      Store.reportError('Could not sign out', error);
    });
  },

  refreshVisiblePage() {
    if (!this.activePage) return;
    this.initNavigation(this.activePage);
    if (this.activePage === 'doctors') {
      if (typeof renderActiveSessionBanner === 'function') renderActiveSessionBanner();
      if (typeof renderDoctors === 'function') renderDoctors();
    } else if (this.activePage === 'schedule') {
      if (typeof renderSlots === 'function') renderSlots();
      if (typeof renderDoctorAppointments === 'function') renderDoctorAppointments();
    } else if (this.activePage === 'profile') {
      if (typeof loadProfileData === 'function') loadProfileData();
      if (typeof renderAppointments === 'function') renderAppointments();
    } else if (this.activePage === 'medicine-corner') {
      if (typeof renderMedicineList === 'function') renderMedicineList();
    } else if (this.activePage === 'consult') {
      if (typeof renderConsultationRoom === 'function') renderConsultationRoom();
    } else if (this.activePage === 'admin' && typeof renderAdminDashboard === 'function') {
      renderAdminDashboard();
    } else if (this.activePage === 'verify' && typeof refreshPrescriptionPage === 'function') {
      refreshPrescriptionPage();
      if (typeof runPublicVerification === 'function') runPublicVerification();
    } else if (this.activePage === 'medicine-report' && typeof renderMedicineReport === 'function') {
      const user = Store.getSession();
      if (user) renderMedicineReport(user, Store.getDB());
    }
  },

  toast(message, type = 'default') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3600);
  },

  escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  },

  validateReportFile(file) {
    const allowedExtensions = /\.(pdf|jpe?g|png)$/i;
    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedExtensions.test(file.name) || (file.type && !allowedTypes.includes(file.type))) {
      return 'Choose a PDF, JPG, or PNG report.';
    }
    if (!file.size || file.size > 5 * 1024 * 1024) {
      return 'Report must be non-empty and no larger than 5 MB.';
    }
    return null;
  },

  getQueryParam(name) {
    return new URLSearchParams(window.location.search).get(name);
  },

  startMedicineReminderService(user) {
    if (this.medicineReminderInterval && this.medicineReminderUserId === user.id) return;
    if (this.medicineReminderInterval) clearInterval(this.medicineReminderInterval);
    this.medicineReminderUserId = user.id;
    this.checkMedicineReminders(user);
    this.medicineReminderInterval = setInterval(() => this.checkMedicineReminders(user), 30000);
    window.addEventListener('storage', () => this.checkMedicineReminders(user));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.checkMedicineReminders(user);
    });
  },

  checkMedicineReminders(user) {
    const activeUser = Store.getSession();
    if (!activeUser || activeUser.id !== user.id || activeUser.role !== 'patient') return;
    const db = Store.getDB();
    const medicines = (db.medicineCorner || []).filter(medicine =>
      medicine.patientId === user.id && medicine.active !== false
    );
    if (!medicines.length) return;

    const now = new Date();
    const dateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now);
    const timeParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(now);
    const part = (parts, type) => parts.find(item => item.type === type).value;
    const date = `${part(dateParts, 'year')}-${part(dateParts, 'month')}-${part(dateParts, 'day')}`;
    const currentMinutes = Number(part(timeParts, 'hour')) * 60 + Number(part(timeParts, 'minute'));
    let changed = false;

    const notify = (title, body, tag) => {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const notification = new Notification(title, { body, tag });
        notification.onclick = () => window.focus();
      } else {
        this.toast(`${title}: ${body}`, 'default');
      }
    };

    medicines.forEach(medicine => {
      if (!medicine.scheduleConfirmed) return;
      medicine.remindersSent = medicine.remindersSent || [];
      medicine.doseLog = medicine.doseLog || {};
      const todayLog = medicine.doseLog[date] || {};
      (medicine.intakeTimes || []).forEach(dose => {
        const [hour, minute] = dose.time.split(':').map(Number);
        const minutesUntil = hour * 60 + minute - currentMinutes;
        const key = `dose:${date}:${dose.time}`;
        if (minutesUntil >= 0 && minutesUntil <= 15 && !todayLog[dose.time] && !medicine.remindersSent.includes(key)) {
          notify('Medicine reminder', `${medicine.name} is scheduled for ${dose.time} in ${minutesUntil} minutes.`, `dose-${medicine.id}-${dose.time}`);
          medicine.remindersSent.push(key);
          changed = true;
        }
      });

      const dosesPerDay = (medicine.intakeTimes || []).reduce((total, dose) => total + Number(dose.units || 1), 0);
      const stock = Number(medicine.stockQuantity) || 0;
      const daysLeft = dosesPerDay > 0 && stock > 0 ? stock / dosesPerDay : null;
      if (dosesPerDay > 0 && stock <= 0 && medicine.outOfStockAlertDate !== date) {
        notify('Medicine stock empty', `Update your remaining stock for ${medicine.name}.`, `stock-${medicine.id}`);
        medicine.outOfStockAlertDate = date;
        changed = true;
      } else if (daysLeft !== null && daysLeft <= 2 && medicine.lowStockAlertDate !== date) {
        notify('Medicine running low', `${medicine.name}: about ${daysLeft.toFixed(1)} day(s) remaining.`, `low-stock-${medicine.id}`);
        medicine.lowStockAlertDate = date;
        changed = true;
      }
    });

    if (changed) Store.saveDB(db);
  },

  renderFooter() {
    const footer = document.getElementById('app-footer');
    if (!footer) return;
    footer.innerHTML = `
      <div>
        <strong>MediConnect BD (v1.0)</strong> • Online Doctor Consultation &amp; QR-Verifiable e-Prescription Platform for Bangladesh
      </div>
      <div style="margin-top:0.35rem;">
        <a href="verify.html">Public Rx Verification</a> •
        <a href="#" onclick="App.showHelpModal(); return false;">Help &amp; FAQ</a>
      </div>
    `;
  },

  showHelpModal() {
    alert(
      'MediConnect BD Quick Guide (v1.0):\n\n' +
      '• Create an account and confirm your email.\n' +
      '• Patient and doctor accounts require administrator verification.\n' +
      '• Medicine reminders work only while the app is open.\n\n' +
      'Emergency Disclaimer: For medical emergencies in Bangladesh, call 999 immediately.'
    );
  }
};