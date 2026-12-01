/* ============================================================
   ROCKWELL TAX & DIGITAL STRATEGIES INC.
   Admin Portal Controller (Vanilla JS)
   ============================================================ */

(function () {
  'use strict';

  // API Base resolution
  const isStaticLocal =
    window.location.protocol === 'file:' ||
    ((window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
      window.location.port !== '3000');
  const API_BASE = isStaticLocal ? 'http://localhost:3000' : '';
  const API_AUTH = `${API_BASE}/api/auth`;
  const API_INQUIRIES = `${API_BASE}/api/inquiries`;
  const API_SITE_STATUS = `${API_BASE}/api/site-status`;

  // State (HttpOnly session cookie is managed by browser; CSRF token kept in sessionStorage/memory)
  let csrfToken = sessionStorage.getItem('rockwell_admin_csrf') || null;
  let allInquiries = [];
  let currentFilter = 'all';
  let currentSearch = '';
  let activeModalInquiry = null;
  let countdownInterval = null;
  let liveStatusCountdownTimer = null;
  let currentSitePublishing = null;
  let pendingPublishingAction = null;

  // DOM Elements
  const authView = document.getElementById('auth-view');
  const dashboardView = document.getElementById('dashboard-view');
  const loginStep = document.getElementById('login-step');
  const forgotStep = document.getElementById('forgot-step');
  const loginForm = document.getElementById('login-form');
  const loginAlert = document.getElementById('login-alert');
  const forgotAlert = document.getElementById('forgot-alert');
  const userDisplayEmail = document.getElementById('user-display-email');
  const btnLogout = document.getElementById('btn-logout');
  const btnRefresh = document.getElementById('btn-refresh');
  const btnExportCsv = document.getElementById('btn-export-csv');

  // Inquiries DOM
  const tableWrap = document.getElementById('table-wrap');
  const tableLoading = document.getElementById('table-loading');
  const tableEmpty = document.getElementById('table-empty');
  const tbody = document.getElementById('inquiries-tbody');
  const searchInput = document.getElementById('search-input');
  const typeTabs = document.querySelectorAll('.type-tab');

  // Metric elements
  const metricTotal = document.getElementById('metric-total');
  const metricNew = document.getElementById('metric-new');
  const metricTax = document.getElementById('metric-tax');
  const metricBusiness = document.getElementById('metric-business');

  // Modal DOM
  const detailModal = document.getElementById('detail-modal');
  const btnCloseModal = document.getElementById('btn-close-modal');
  const modalClientName = document.getElementById('modal-client-name');
  const modalTypeBadge = document.getElementById('modal-type-badge');
  const modalContent = document.getElementById('modal-content');
  const modalStatusSelect = document.getElementById('modal-status-select');
  const modalSaveBtn = document.getElementById('modal-save-btn');
  const modalEmailBtn = document.getElementById('modal-email-btn');
  const modalDeleteBtn = document.getElementById('modal-delete-btn');

  // Pagination DOM & State
  const PAGE_SIZE = 10;
  let currentPage = 1;
  let pendingDeleteInquiry = null;
  const tablePagination = document.getElementById('table-pagination');
  const paginationInfo = document.getElementById('pagination-info');
  const paginationPages = document.getElementById('pagination-pages');
  const btnPagePrev = document.getElementById('btn-page-prev');
  const btnPageNext = document.getElementById('btn-page-next');

  // Delete Confirmation Modal DOM
  const deleteConfirmModal = document.getElementById('delete-confirm-modal');
  const deleteTargetInfo = document.getElementById('delete-target-info');
  const deleteModalError = document.getElementById('delete-modal-error');
  const deleteAdminPassword = document.getElementById('delete-admin-password');
  const btnCloseDeleteModal = document.getElementById('btn-close-delete-modal');
  const btnCancelDeleteModal = document.getElementById('btn-cancel-delete-modal');
  const btnConfirmDeleteModal = document.getElementById('btn-confirm-delete-modal');

  // Forgot password DOM
  const btnShowForgot = document.getElementById('btn-show-forgot');
  const btnBackLogin = document.getElementById('btn-back-login');
  const btnSendCode = document.getElementById('btn-send-code');
  const btnSubmitReset = document.getElementById('btn-submit-reset');
  const forgotSubEmail = document.getElementById('forgot-sub-email');
  const forgotSubVerify = document.getElementById('forgot-sub-verify');
  const forgotEmailInput = document.getElementById('forgot-email');
  const resetCodeInput = document.getElementById('reset-code');
  const newPasswordInput = document.getElementById('new-password');
  const confirmPasswordInput = document.getElementById('confirm-password');
  const timerCountdown = document.getElementById('timer-countdown');

  // Publishing Controls DOM
  const pubStatusBadge = document.getElementById('pub-status-badge');
  const pubStatusBadgeText = document.getElementById('pub-status-badge-text');
  const pubStatusDetail = document.getElementById('pub-status-detail');
  const btnModeComingSoon = document.getElementById('btn-mode-coming-soon');
  const btnModeSchedule = document.getElementById('btn-mode-schedule');
  const btnModePublish = document.getElementById('btn-mode-publish');
  const pubScheduleDrawer = document.getElementById('pub-schedule-drawer');
  const pubDatetimeInput = document.getElementById('pub-datetime-input');
  const pubDatetimeHint = document.getElementById('pub-datetime-hint');
  const btnSaveSchedule = document.getElementById('btn-save-schedule');
  const btnCancelSchedule = document.getElementById('btn-cancel-schedule');
  const pubSchedulePreview = document.getElementById('pub-schedule-preview');
  const pubPreviewD = document.getElementById('pub-preview-d');
  const pubPreviewH = document.getElementById('pub-preview-h');
  const pubPreviewM = document.getElementById('pub-preview-m');
  const pubPreviewS = document.getElementById('pub-preview-s');
  const pubPresetPills = document.querySelectorAll('.pub-preset-pill');

  // Confirmation Modal DOM
  const pubConfirmModal = document.getElementById('pub-confirm-modal');
  const btnClosePubModal = document.getElementById('btn-close-pub-modal');
  const btnCancelPubModal = document.getElementById('btn-cancel-pub-modal');
  const btnExecutePubModal = document.getElementById('btn-execute-pub-modal');
  const pubModalEyebrow = document.getElementById('pub-modal-eyebrow');
  const pubModalTitle = document.getElementById('pub-modal-title');
  const pubModalMessage = document.getElementById('pub-modal-message');
  const pubModalImpact = document.getElementById('pub-modal-impact');
  const toastContainer = document.getElementById('admin-toast-container');

  /* ── 1. App Initialization ── */
  async function init() {
    setupAuthListeners();
    setupDashboardListeners();

    // Clean up any legacy unsigned token in localStorage
    try { localStorage.removeItem('rockwell_admin_token'); } catch (_) {}

    try {
      const res = await fetch(`${API_AUTH}?action=session`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.authenticated) {
          csrfToken = data.csrfToken || null;
          if (csrfToken) sessionStorage.setItem('rockwell_admin_csrf', csrfToken);
          if (data.user?.email) userDisplayEmail.textContent = data.user.email;
          showDashboard();
          fetchInquiries();
          fetchPublishingStatus();
          startPublishingLiveSync();
          return;
        }
      }
    } catch (_) {}

    showAuth();
  }

  function showAuth() {
    authView.style.display = 'flex';
    dashboardView.style.display = 'none';
  }

  function showDashboard() {
    authView.style.display = 'none';
    dashboardView.style.display = 'block';
  }

  /* ── 2. Auth Listeners ── */
  function setupAuthListeners() {
    // Show / Hide Password Eye Toggles
    document.querySelectorAll('[data-toggle-password]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const targetId = this.getAttribute('data-toggle-password');
        const input = document.getElementById(targetId);
        if (!input) return;
        const showing = input.type === 'password';
        input.type = showing ? 'text' : 'password';
        this.setAttribute('aria-pressed', showing ? 'true' : 'false');
        this.setAttribute('aria-label', showing ? 'Hide password' : 'Show password');
        this.setAttribute('title', showing ? 'Hide password' : 'Show password');
        const eye = this.querySelector('.icon-eye');
        const eyeOff = this.querySelector('.icon-eye-off');
        if (eye) eye.style.display = showing ? 'none' : '';
        if (eyeOff) eyeOff.style.display = showing ? '' : 'none';
      });
    });

    // Login form submit
    loginForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      loginAlert.style.display = 'none';

      const email = document.getElementById('admin-email').value.trim();
      const password = document.getElementById('admin-password').value;
      const btn = document.getElementById('btn-login');

      if (!email || !password) {
        showLoginAlert('Please enter both email and password.');
        return;
      }

      btn.disabled = true;
      btn.innerHTML = '<span>Verifying credentials...</span>';

      try {
        const res = await fetch(`${API_AUTH}?action=login`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          showLoginAlert(data.error || 'Invalid credentials or login locked.');
          btn.disabled = false;
          btn.innerHTML = '<span>Sign In to Dashboard</span>';
          return;
        }

        csrfToken = data.csrfToken || null;
        if (csrfToken) sessionStorage.setItem('rockwell_admin_csrf', csrfToken);
        userDisplayEmail.textContent = data.user?.email || email;

        btn.disabled = false;
        btn.innerHTML = '<span>Sign In to Dashboard</span>';
        showDashboard();
        fetchInquiries();
        fetchPublishingStatus();
        startPublishingLiveSync();
      } catch (err) {
        showLoginAlert('Unable to reach auth server. Please check your network connection.');
        btn.disabled = false;
        btn.innerHTML = '<span>Sign In to Dashboard</span>';
      }
    });

    // Toggle forgot password view
    btnShowForgot.addEventListener('click', function () {
      loginStep.style.display = 'none';
      forgotStep.style.display = 'block';
      forgotAlert.style.display = 'none';
      forgotSubEmail.style.display = 'block';
      forgotSubVerify.style.display = 'none';
      clearInterval(countdownInterval);
    });

    btnBackLogin.addEventListener('click', function () {
      forgotStep.style.display = 'none';
      loginStep.style.display = 'block';
      clearInterval(countdownInterval);
    });

    // Step A: Send 2-minute reset code
    btnSendCode.addEventListener('click', async function () {
      const email = forgotEmailInput.value.trim();
      if (!email) {
        showForgotAlert('Please enter your admin email address.', 'error');
        return;
      }

      btnSendCode.disabled = true;
      btnSendCode.textContent = 'Sending code via Resend...';

      try {
        const res = await fetch(`${API_AUTH}?action=forgot-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        const data = await res.json();

        if (!res.ok) {
          showForgotAlert(data.error || 'Failed to send verification code.', 'error');
          btnSendCode.disabled = false;
          btnSendCode.textContent = 'Send 2-Min Verification Code';
          return;
        }

        showForgotAlert(data.message, 'success');
        forgotSubEmail.style.display = 'none';
        forgotSubVerify.style.display = 'block';
        start2MinCountdown();
      } catch (err) {
        showForgotAlert('Error communicating with mail service.', 'error');
        btnSendCode.disabled = false;
        btnSendCode.textContent = 'Send 2-Min Verification Code';
      }
    });

    // Step B: Submit reset code & new password
    btnSubmitReset.addEventListener('click', async function () {
      const email = forgotEmailInput.value.trim();
      const code = resetCodeInput.value.trim();
      const newPassword = newPasswordInput.value;
      const confirmPassword = confirmPasswordInput.value;

      if (!code || code.length !== 6) {
        showForgotAlert('Please enter the valid 6-digit code.', 'error');
        return;
      }

      if (!newPassword || newPassword.length < 8) {
        showForgotAlert('Password must be at least 8 characters long.', 'error');
        return;
      }

      if (newPassword !== confirmPassword) {
        showForgotAlert('Passwords do not match.', 'error');
        return;
      }

      btnSubmitReset.disabled = true;
      btnSubmitReset.textContent = 'Updating password...';

      try {
        const res = await fetch(`${API_AUTH}?action=reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code, newPassword })
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          showForgotAlert(data.error || 'Failed to reset password. Code may have expired.', 'error');
          btnSubmitReset.disabled = false;
          btnSubmitReset.textContent = 'Confirm & Update Password';
          return;
        }

        clearInterval(countdownInterval);
        showForgotAlert('Password updated successfully! You can now log in.', 'success');
        setTimeout(function () {
          forgotStep.style.display = 'none';
          loginStep.style.display = 'block';
          document.getElementById('admin-password').value = newPassword;
        }, 1200);
      } catch (err) {
        showForgotAlert('Failed to update password. Please try again.', 'error');
        btnSubmitReset.disabled = false;
        btnSubmitReset.textContent = 'Confirm & Update Password';
      }
    });
  }

  function start2MinCountdown() {
    let timeLeft = 120; // 2 minutes in seconds
    clearInterval(countdownInterval);

    function tick() {
      const mins = Math.floor(timeLeft / 60);
      const secs = timeLeft % 60;
      timerCountdown.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

      if (timeLeft <= 0) {
        clearInterval(countdownInterval);
        showForgotAlert('⏱️ The verification code has expired. Please request a new code.', 'error');
        btnSubmitReset.disabled = true;
      }
      timeLeft--;
    }

    tick();
    countdownInterval = setInterval(tick, 1000);
  }

  function showLoginAlert(msg) {
    loginAlert.textContent = msg;
    loginAlert.style.display = 'block';
  }

  function showForgotAlert(msg, type = 'error') {
    forgotAlert.textContent = msg;
    forgotAlert.className = `admin-alert admin-alert--${type}`;
    forgotAlert.style.display = 'block';
  }

  /* ── 3. Dashboard Listeners ── */
  function setupDashboardListeners() {
    // Logout (revokes server session & clears HttpOnly cookie)
    btnLogout.addEventListener('click', async function () {
      try {
        await fetch(`${API_AUTH}?action=logout`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken || ''
          }
        });
      } catch (_) {}
      csrfToken = null;
      sessionStorage.removeItem('rockwell_admin_csrf');
      localStorage.removeItem('rockwell_admin_token');
      showAuth();
    });

    // Refresh
    btnRefresh.addEventListener('click', function () {
      fetchInquiries();
      fetchPublishingStatus();
    });

    // Site Publishing Manager Setup
    setupPublishingListeners();

    // Search filter
    searchInput.addEventListener('input', function (e) {
      currentSearch = e.target.value.toLowerCase().trim();
      currentPage = 1;
      renderInquiries();
    });

    // Type tabs
    const typeFilterSelect = document.getElementById('type-filter-select');

    typeTabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        typeTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentFilter = tab.getAttribute('data-type');
        if (typeFilterSelect) typeFilterSelect.value = currentFilter;
        currentPage = 1;
        renderInquiries();
      });
    });

    // Mobile combo box filter
    if (typeFilterSelect) {
      typeFilterSelect.addEventListener('change', function (e) {
        currentFilter = e.target.value;
        typeTabs.forEach(t => {
          t.classList.toggle('active', t.getAttribute('data-type') === currentFilter);
        });
        currentPage = 1;
        renderInquiries();
      });
    }

    // Pagination Navigation Listeners
    if (btnPagePrev) {
      btnPagePrev.addEventListener('click', function () {
        if (currentPage > 1) {
          currentPage--;
          renderInquiries();
          scrollToTableTop();
        }
      });
    }

    if (btnPageNext) {
      btnPageNext.addEventListener('click', function () {
        const filtered = getFilteredInquiries();
        const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        if (currentPage < totalPages) {
          currentPage++;
          renderInquiries();
          scrollToTableTop();
        }
      });
    }

    // Export branded Excel workbook
    btnExportCsv.addEventListener('click', exportExcel);

    // Modal close
    btnCloseModal.addEventListener('click', function () {
      detailModal.style.display = 'none';
    });

    detailModal.addEventListener('click', function (e) {
      if (e.target === detailModal) detailModal.style.display = 'none';
    });

    // Modal save status
    modalSaveBtn.addEventListener('click', async function () {
      if (!activeModalInquiry) return;
      const newStatus = modalStatusSelect.value;
      modalSaveBtn.disabled = true;
      modalSaveBtn.textContent = 'Saving...';

      try {
        const res = await fetch(API_INQUIRIES, {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken || ''
          },
          body: JSON.stringify({ id: activeModalInquiry.id, status: newStatus })
        });
        const data = await res.json();

        if (res.ok && data.success) {
          activeModalInquiry.status = newStatus;
          // Update in array
          const idx = allInquiries.findIndex(i => i.id === activeModalInquiry.id);
          if (idx !== -1) allInquiries[idx].status = newStatus;
          renderInquiries();
          updateMetrics();
          detailModal.style.display = 'none';
        } else {
          alert(data.error || 'Failed to update status');
        }
      } catch (e) {
        alert('Network error updating status');
      } finally {
        modalSaveBtn.disabled = false;
        modalSaveBtn.textContent = 'Save Changes';
      }
    });

    // Modal delete inquiry (opens high-security delete confirmation modal)
    if (modalDeleteBtn) {
      modalDeleteBtn.addEventListener('click', function () {
        if (!activeModalInquiry) return;
        openDeleteModal(activeModalInquiry.id);
      });
    }

    // Delete confirmation modal listeners
    if (btnCloseDeleteModal) {
      btnCloseDeleteModal.addEventListener('click', closeDeleteModal);
    }
    if (btnCancelDeleteModal) {
      btnCancelDeleteModal.addEventListener('click', closeDeleteModal);
    }
    if (deleteConfirmModal) {
      deleteConfirmModal.addEventListener('click', function (e) {
        if (e.target === deleteConfirmModal) closeDeleteModal();
      });
    }
    if (btnConfirmDeleteModal) {
      btnConfirmDeleteModal.addEventListener('click', executePermanentDelete);
    }
    if (deleteAdminPassword) {
      deleteAdminPassword.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          executePermanentDelete();
        }
      });
    }
  }

  /* ── 4. Fetch Inquiries from Database ── */
  async function fetchInquiries() {
    const loadingTextEl = tableLoading.querySelector('.admin-loading-text');
    tableLoading.classList.remove('is-error');
    if (loadingTextEl) loadingTextEl.textContent = 'Loading inquiries from database...';
    tableLoading.style.display = 'flex';
    tableEmpty.style.display = 'none';
    tableWrap.style.display = 'none';

    if (btnRefresh) {
      btnRefresh.disabled = true;
      btnRefresh.classList.add('is-loading');
    }

    try {
      const res = await fetch(API_INQUIRIES, {
        credentials: 'same-origin'
      });

      if (res.status === 401) {
        sessionStorage.removeItem('rockwell_admin_csrf');
        csrfToken = null;
        showAuth();
        return;
      }

      const data = await res.json();
      allInquiries = data.inquiries || [];

      tableLoading.style.display = 'none';
      tableWrap.style.display = 'block';

      updateMetrics();
      renderInquiries();
    } catch (err) {
      tableLoading.classList.add('is-error');
      if (loadingTextEl) {
        loadingTextEl.textContent = 'Error connecting to database. Please refresh or check connection.';
      } else {
        tableLoading.textContent = 'Error connecting to database. Please refresh or check connection.';
      }
    } finally {
      if (btnRefresh) {
        btnRefresh.disabled = false;
        btnRefresh.classList.remove('is-loading');
      }
    }
  }

  /* ── 5. Render Inquiries Table & Pagination ── */
  function getFilteredInquiries() {
    let filtered = allInquiries;

    // Filter by Type
    if (currentFilter !== 'all') {
      filtered = filtered.filter(item => item.type === currentFilter);
    }

    // Filter by Search
    if (currentSearch) {
      filtered = filtered.filter(item => {
        const text = `${item.name} ${item.email} ${item.phone || ''} ${item.type} ${JSON.stringify(item.details)}`.toLowerCase();
        return text.includes(currentSearch);
      });
    }

    return filtered;
  }

  function scrollToTableTop() {
    const target = document.querySelector('.admin-controls') || tableWrap;
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderInquiries() {
    const filtered = getFilteredInquiries();

    if (filtered.length === 0) {
      tbody.innerHTML = '';
      tableEmpty.style.display = 'block';
      tableWrap.style.display = 'none';
      if (tablePagination) tablePagination.style.display = 'none';
      return;
    }

    tableEmpty.style.display = 'none';
    tableWrap.style.display = 'block';

    const totalCount = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;

    const startIdx = (currentPage - 1) * PAGE_SIZE;
    const endIdx = Math.min(startIdx + PAGE_SIZE, totalCount);
    const pageItems = filtered.slice(startIdx, endIdx);

    // Update pagination controls
    if (tablePagination) {
      tablePagination.style.display = 'flex';
      if (paginationInfo) {
        paginationInfo.textContent = `Showing ${startIdx + 1}–${endIdx} of ${totalCount} inquiries`;
      }
      if (btnPagePrev) {
        btnPagePrev.disabled = (currentPage === 1);
      }
      if (btnPageNext) {
        btnPageNext.disabled = (currentPage === totalPages);
      }
      if (paginationPages) {
        paginationPages.innerHTML = '';
        for (let p = 1; p <= totalPages; p++) {
          const pageBtn = document.createElement('button');
          pageBtn.type = 'button';
          pageBtn.className = `pagination-page-btn ${p === currentPage ? 'active' : ''}`;
          pageBtn.setAttribute('data-page', String(p));
          pageBtn.textContent = String(p);
          pageBtn.setAttribute('aria-label', `Page ${p}`);
          pageBtn.addEventListener('click', function () {
            if (currentPage !== p) {
              currentPage = p;
              renderInquiries();
              scrollToTableTop();
            }
          });
          paginationPages.appendChild(pageBtn);
        }
      }
    }

    tbody.innerHTML = pageItems.map(item => {
      const dateStr = formatDate(item.created_at);
      const typeBadge = getTypeBadge(item.type);
      const statusBadge = getStatusBadge(item.status);

      return `
        <tr class="inquiry-row" data-id="${item.id}">
          <td class="col-date">
            <div class="inquiry-card-header">
              <div style="font-weight:600;color:#29211D;">${dateStr.date}</div>
              <div class="client-meta">${dateStr.time}</div>
            </div>
          </td>
          <td class="col-client">
            <div class="inquiry-card-name">${escapeHtml(item.name)}</div>
          </td>
          <td class="col-contact">
            <div class="inquiry-card-contact">
              <div><a href="mailto:${escapeHtml(item.email)}">${escapeHtml(item.email)}</a></div>
              <div class="client-meta">${escapeHtml(item.phone || 'No phone provided')}</div>
            </div>
          </td>
          <td class="col-type">
            <div class="inquiry-card-type-row">
              ${typeBadge}
              ${item.service_requested ? `<div class="client-meta" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.service_requested)}</div>` : ''}
            </div>
          </td>
          <td class="col-status">
            <div>${statusBadge}</div>
          </td>
          <td class="col-actions text-right">
            <div class="row-actions-group">
              <button type="button" class="btn btn--outline-dark btn--sm btn-view-detail" data-id="${item.id}" title="View details">
                View Details
              </button>
              <button type="button" class="btn-delete-row btn-delete-inquiry" data-id="${item.id}" title="Permanently delete inquiry">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
                <span>Delete</span>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    // Attach row click listeners
    tbody.querySelectorAll('.btn-view-detail').forEach(btn => {
      btn.addEventListener('click', function () {
        const id = Number(btn.getAttribute('data-id'));
        openDetailModal(id);
      });
    });

    tbody.querySelectorAll('.btn-delete-inquiry').forEach(btn => {
      btn.addEventListener('click', function () {
        const id = Number(btn.getAttribute('data-id'));
        openDeleteModal(id);
      });
    });
  }

  /* ── 5.1 Permanent Delete Modal Logic ── */
  function openDeleteModal(id) {
    const item = allInquiries.find(i => i.id === id) || (activeModalInquiry && activeModalInquiry.id === id ? activeModalInquiry : null);
    if (!item) return;

    pendingDeleteInquiry = item;
    if (deleteTargetInfo) {
      deleteTargetInfo.innerHTML = `Client: <strong>${escapeHtml(item.name)}</strong> (#${item.id}) &bull; ${escapeHtml(item.email)}`;
    }
    if (deleteAdminPassword) {
      deleteAdminPassword.value = '';
    }
    if (deleteModalError) {
      deleteModalError.style.display = 'none';
      deleteModalError.textContent = '';
    }
    if (deleteConfirmModal) {
      deleteConfirmModal.style.display = 'flex';
      setTimeout(() => {
        if (deleteAdminPassword) deleteAdminPassword.focus();
      }, 50);
    }
  }

  function closeDeleteModal() {
    pendingDeleteInquiry = null;
    if (deleteAdminPassword) deleteAdminPassword.value = '';
    if (deleteModalError) {
      deleteModalError.style.display = 'none';
      deleteModalError.textContent = '';
    }
    if (deleteConfirmModal) {
      deleteConfirmModal.style.display = 'none';
    }
  }

  async function executePermanentDelete() {
    if (!pendingDeleteInquiry) return;
    const password = (deleteAdminPassword ? deleteAdminPassword.value : '').trim();

    if (!password) {
      if (deleteModalError) {
        deleteModalError.textContent = 'Please enter your admin account password to confirm permanent deletion.';
        deleteModalError.style.display = 'block';
      }
      if (deleteAdminPassword) deleteAdminPassword.focus();
      return;
    }

    if (deleteModalError) deleteModalError.style.display = 'none';

    const originalBtnHtml = btnConfirmDeleteModal.innerHTML;
    btnConfirmDeleteModal.disabled = true;
    btnConfirmDeleteModal.innerHTML = 'Deleting...';

    const deletedId = pendingDeleteInquiry.id;

    try {
      const res = await fetch(`${API_INQUIRIES}?id=${encodeURIComponent(deletedId)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken || ''
        },
        body: JSON.stringify({ password })
      });
      const data = await res.json();

      if (res.ok && data.success) {
        allInquiries = allInquiries.filter(i => i.id !== deletedId);

        // Adjust pagination if needed
        const remaining = getFilteredInquiries();
        const maxPage = Math.max(1, Math.ceil(remaining.length / PAGE_SIZE));
        if (currentPage > maxPage) {
          currentPage = maxPage;
        }

        renderInquiries();
        updateMetrics();

        // If detail modal is open for the deleted item, close it
        if (activeModalInquiry && activeModalInquiry.id === deletedId) {
          detailModal.style.display = 'none';
          activeModalInquiry = null;
        }

        closeDeleteModal();

        if (typeof showToast === 'function') {
          showToast(`Inquiry #${deletedId} permanently deleted from database`, 'success');
        } else {
          alert('Inquiry permanently deleted from database');
        }
      } else {
        if (deleteModalError) {
          deleteModalError.textContent = data.error || 'Failed to delete inquiry. Please verify your password.';
          deleteModalError.style.display = 'block';
        } else {
          alert(data.error || 'Failed to delete inquiry.');
        }
        if (deleteAdminPassword) {
          deleteAdminPassword.select();
          deleteAdminPassword.focus();
        }
      }
    } catch (err) {
      if (deleteModalError) {
        deleteModalError.textContent = 'Network or server error while deleting. Please check connection and try again.';
        deleteModalError.style.display = 'block';
      } else {
        alert('Network error while deleting inquiry');
      }
    } finally {
      btnConfirmDeleteModal.disabled = false;
      btnConfirmDeleteModal.innerHTML = originalBtnHtml;
    }
  }

  /* ── 6. Update Metric Cards ── */
  function updateMetrics() {
    const total = allInquiries.length;
    const newCount = allInquiries.filter(i => i.status === 'new').length;
    const taxCount = allInquiries.filter(i => i.type === 'w2_tax' || i.type === '1099_tax').length;
    const bizCount = allInquiries.filter(i => i.type === 'firm_support' || i.type === 'bookkeeping' || i.type === 'digital_services').length;

    metricTotal.textContent = total;
    metricNew.textContent = newCount;
    metricTax.textContent = taxCount;
    metricBusiness.textContent = bizCount;
  }

  /* ── 7. Open Detail Modal ── */
  function openDetailModal(id) {
    const item = allInquiries.find(i => i.id === id);
    if (!item) return;

    activeModalInquiry = item;
    modalClientName.textContent = item.name;
    modalTypeBadge.textContent = formatTypeLabel(item.type);
    modalStatusSelect.value = item.status || 'new';

    modalEmailBtn.setAttribute('href', `mailto:${item.email}?subject=Regarding%20your%20inquiry%20with%20Rockwell%20Tax%20%26%20Digital%20Strategies`);

    const details = item.details || {};
    const detailsRows = Object.entries(details)
      .map(([k, v]) => `
        <tr>
          <td class="detail-label">${formatKey(k)}</td>
          <td><strong>${escapeHtml(String(v))}</strong></td>
        </tr>
      `).join('');

    const dateStr = formatDate(item.created_at);

    modalContent.innerHTML = `
      <div class="detail-section-title">Client Information</div>
      <table class="detail-table" style="margin-bottom:1.25rem;">
        <tr><td class="detail-label">Full Name</td><td><strong>${escapeHtml(item.name)}</strong></td></tr>
        <tr><td class="detail-label">Email</td><td><a href="mailto:${escapeHtml(item.email)}" style="color:#3892A9;">${escapeHtml(item.email)}</a></td></tr>
        <tr><td class="detail-label">Phone</td><td>${escapeHtml(item.phone || 'None')}</td></tr>
        <tr><td class="detail-label">Submitted On</td><td>${dateStr.date} at ${dateStr.time}</td></tr>
        ${item.service_requested ? `<tr><td class="detail-label">Specific Request</td><td>${escapeHtml(item.service_requested)}</td></tr>` : ''}
      </table>

      <div class="detail-section-title">Intake &amp; Form Details</div>
      <table class="detail-table">
        ${detailsRows || '<tr><td colspan="2" style="text-align:center;color:#8C827A;">No additional custom parameters submitted.</td></tr>'}
      </table>
    `;

    detailModal.style.display = 'flex';
  }

  /* ── 8. Export branded Excel workbook ── */
  async function exportExcel() {
    if (allInquiries.length === 0) {
      alert('No inquiries to export.');
      return;
    }

    if (!window.ExcelJS) {
      alert('The Excel export tool is still loading. Please try again in a moment.');
      return;
    }

    const originalLabel = btnExportCsv.innerHTML;
    btnExportCsv.disabled = true;
    btnExportCsv.textContent = 'Preparing Excel...';

    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Rockwell Tax & Digital Strategies Inc.';
      workbook.created = new Date();

      const worksheet = workbook.addWorksheet('Client Inquiries', {
        views: [{ state: 'frozen', ySplit: 6, showGridLines: false }]
      });

      const brandDark = '29211D';
      const brandBlue = '3892A9';
      const brandTan = 'BCA18A';
      const lightTan = 'F8F6F3';
      const headers = ['ID', 'Date Submitted', 'Inquiry Type', 'Client Name', 'Email Address', 'Phone Number', 'Status', 'Service Requested', 'Details'];
      const rows = allInquiries.map(i => [
        Number(i.id) || '',
        i.created_at ? new Date(i.created_at) : '',
        formatInquiryType(i.type),
        i.name || '',
        i.email || '',
        i.phone || '',
        formatStatus(i.status),
        i.service_requested || '',
        formatInquiryDetails(i.details)
      ]);

      worksheet.mergeCells('A1:I1');
      worksheet.mergeCells('A2:I2');
      // Fill the full merged row with dark background
      worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${brandDark}` } };
      worksheet.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${lightTan}` } };
      // Title text — indented to clear the logo (logo spans ~2 cols at col A width 10 + col B width 22)
      worksheet.getCell('A1').value = '        Client Inquiries & Leads';
      worksheet.getCell('A1').font = { name: 'Arial', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getCell('A1').alignment = { vertical: 'middle' };
      worksheet.getCell('A2').value = `Exported ${new Date().toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })}`;
      worksheet.getCell('A2').font = { name: 'Arial', size: 10, italic: true, color: { argb: `FF${brandDark}` } };
      worksheet.getCell('A2').alignment = { vertical: 'middle', indent: 10 };

      worksheet.getRow(1).height = 38;
      worksheet.getRow(2).height = 20;
      worksheet.getRow(3).height = 6;
      for (let col = 1; col <= headers.length; col++) {
        worksheet.getRow(3).getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${brandTan}` } };
      }
      worksheet.getRow(4).height = 8;

      try {
        const logoResponse = await fetch('/assets/images/rockwell-logo.png');
        if (logoResponse.ok) {
          const logoBlob = await logoResponse.blob();
          const logoDataUrl = await new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(logoBlob);
          });
          const logoId = workbook.addImage({ base64: logoDataUrl, extension: 'png' });
          worksheet.addImage(logoId, { tl: { col: 0, row: 0 }, ext: { width: 118, height: 48 } });
        }
      } catch (_) {
        // The file remains useful even if the logo cannot be downloaded.
      }

      worksheet.addTable({
        name: 'ClientInquiriesTable',
        ref: 'A6',
        headerRow: true,
        totalsRow: false,
        style: { theme: null, showRowStripes: false },
        columns: headers.map(name => ({ name })),
        rows
      });

      const lastRow = rows.length + 6;
      const cellBorder = {
        top: { style: 'thin', color: { argb: 'FFE5DED7' } },
        left: { style: 'thin', color: { argb: 'FFE5DED7' } },
        bottom: { style: 'thin', color: { argb: 'FFE5DED7' } },
        right: { style: 'thin', color: { argb: 'FFE5DED7' } }
      };
      for (let rowNumber = 6; rowNumber <= lastRow; rowNumber++) {
        for (let columnNumber = 1; columnNumber <= headers.length; columnNumber++) {
          const cell = worksheet.getRow(rowNumber).getCell(columnNumber);
          cell.font = { name: 'Arial', size: 10, color: { argb: `FF${brandDark}` } };
          cell.alignment = { vertical: 'top', wrapText: true };
          cell.border = cellBorder;
        }
      }
      worksheet.getRow(6).height = 28;
      // Set header cells individually — row-level fill doesn't override table style
      for (let col = 1; col <= headers.length; col++) {
        const cell = worksheet.getRow(6).getCell(col);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${brandBlue}` } };
        cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      }
      worksheet.getColumn(1).width = 10;
      worksheet.getColumn(2).width = 22;
      worksheet.getColumn(3).width = 22;
      worksheet.getColumn(4).width = 26;
      worksheet.getColumn(5).width = 32;
      worksheet.getColumn(6).width = 18;
      worksheet.getColumn(7).width = 14;
      worksheet.getColumn(8).width = 30;
      worksheet.getColumn(9).width = 58;
      worksheet.getColumn(2).numFmt = 'mmm d, yyyy h:mm AM/PM';

      for (let rowNumber = 7; rowNumber <= lastRow; rowNumber++) {
        const row = worksheet.getRow(rowNumber);
        // Alternating row stripe — only across data columns A:I
        const isEvenRow = (rowNumber % 2 === 0);
        const stripeFill = isEvenRow
          ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F4F7' } }   // light teal tint
          : { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };  // white
        for (let col = 1; col <= headers.length; col++) {
          row.getCell(col).fill = stripeFill;
        }
        // Auto-fit row height based on Details cell content (col 9, width 58 chars)
        const detailsCell = row.getCell(9);
        const detailsText = detailsCell.value ? String(detailsCell.value) : '';
        const lineCount = detailsText.split('\n').reduce((acc, line) => {
          return acc + Math.max(1, Math.ceil(line.length / 56));
        }, 0);
        row.height = Math.max(20, lineCount * 15);
        row.getCell(1).alignment = { horizontal: 'center', vertical: 'top' };
        row.getCell(2).alignment = { horizontal: 'center', vertical: 'top', wrapText: true };
        row.getCell(3).alignment = { vertical: 'top', wrapText: true };
        row.getCell(4).alignment = { vertical: 'top', wrapText: true };
        row.getCell(5).alignment = { vertical: 'top', wrapText: true };
        row.getCell(6).alignment = { vertical: 'top', wrapText: true };
        row.getCell(7).font = { name: 'Arial', size: 10, bold: true, color: { argb: `FF${brandDark}` } };
        row.getCell(7).alignment = { horizontal: 'center', vertical: 'top' };
        row.getCell(8).alignment = { vertical: 'top', wrapText: true };
        row.getCell(9).alignment = { vertical: 'top', wrapText: true };
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `rockwell_inquiries_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Excel export failed:', error);
      alert('Unable to create the Excel file. Please try again.');
    } finally {
      btnExportCsv.disabled = false;
      btnExportCsv.innerHTML = originalLabel;
    }
  }

  function formatInquiryType(type) {
    return {
      w2_tax: 'W-2 Individual Tax',
      '1099_tax': '1099 Self-Employed Tax',
      firm_support: 'Tax Firm Support',
      bookkeeping: 'Bookkeeping',
      digital_services: 'Digital Services'
    }[type] || 'General Contact';
  }

  function formatStatus(status) {
    return String(status || 'new').replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase());
  }

  function formatInquiryDetails(details) {
    return Object.entries(details || {})
      .map(([key, value]) => `${key.replace(/([A-Z])/g, ' $1').replace(/^./, character => character.toUpperCase())}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
      .join('\n');
  }

  /* ── Helper Functions ── */
  function formatDate(isoStr) {
    if (!isoStr) return { date: 'N/A', time: '' };
    const d = new Date(isoStr);
    return {
      date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      time: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    };
  }

  function getTypeBadge(type) {
    switch (type) {
      case 'w2_tax':
        return '<span class="badge badge--type-w2">W-2 Individual</span>';
      case '1099_tax':
        return '<span class="badge badge--type-1099">1099 Self-Employed</span>';
      case 'firm_support':
        return '<span class="badge badge--type-firm">Tax Firm Support</span>';
      case 'bookkeeping':
        return '<span class="badge badge--type-bookkeeping">Bookkeeping</span>';
      case 'digital_services':
        return '<span class="badge badge--type-digital">Digital Services</span>';
      default:
        return '<span class="badge badge--type-contact">General Contact</span>';
    }
  }

  function getStatusBadge(status) {
    switch (status) {
      case 'new':
        return '<span class="badge badge--status-new">New</span>';
      case 'reviewed':
        return '<span class="badge badge--status-reviewed">Reviewed</span>';
      case 'contacted':
        return '<span class="badge badge--status-contacted">Contacted</span>';
      case 'completed':
        return '<span class="badge badge--status-completed">Completed</span>';
      case 'spam_archived':
        return '<span class="badge">Spam / Archived</span>';
      default:
        return `<span class="badge">${escapeHtml(status || 'new')}</span>`;
    }
  }

  function formatTypeLabel(type) {
    switch (type) {
      case 'w2_tax': return 'Individual Tax Return (W-2)';
      case '1099_tax': return 'Self-Employed / 1099 Tax Return';
      case 'firm_support': return 'Tax Firm Back-Office Support';
      case 'bookkeeping': return 'Bookkeeping Services';
      case 'digital_services': return 'Digital Services';
      default: return 'General Inquiry';
    }
  }

  function formatKey(key) {
    return key
      .replace(/_/g, ' ')
      .replace(/\b\w/g, l => l.toUpperCase());
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, function (m) {
      switch (m) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return m;
      }
    });
  }

  /* ══════════════════════════════════════════════
     SITE VISIBILITY & LAUNCH SCHEDULER
     ══════════════════════════════════════════════ */
  function getLocalDatetimeString(date) {
    const pad = n => String(n).padStart(2, '0');
    const y = date.getFullYear();
    const m = pad(date.getMonth() + 1);
    const d = pad(date.getDate());
    const hh = pad(date.getHours());
    const mm = pad(date.getMinutes());
    return `${y}-${m}-${d}T${hh}:${mm}`;
  }

  function showToast(message, type = 'info') {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `admin-toast admin-toast--${type}`;
    
    let iconSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
    if (type === 'success') {
      iconSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
    } else if (type === 'error') {
      iconSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
    }

    toast.innerHTML = `
      <span style="display:flex; align-items:center; flex-shrink:0;">${iconSvg}</span>
      <span>${escapeHtml(message)}</span>
    `;

    toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-10px)';
      setTimeout(() => toast.remove(), 300);
    }, 4500);
  }

  // ── Confirmation Modal Functions (Module Level Scope) ──
  function openPublishModal(action) {
    pendingPublishingAction = action;
    if (pubModalEyebrow) pubModalEyebrow.textContent = action.eyebrow;
    if (pubModalTitle) pubModalTitle.textContent = action.title;
    if (pubModalMessage) pubModalMessage.textContent = action.message;
    if (pubModalImpact) pubModalImpact.textContent = action.impact;
    if (pubConfirmModal) pubConfirmModal.style.display = 'flex';
  }

  function closePublishModal() {
    pendingPublishingAction = null;
    if (pubConfirmModal) pubConfirmModal.style.display = 'none';
  }

  let livePublishingSyncTimer = null;
  function startPublishingLiveSync() {
    clearInterval(livePublishingSyncTimer);
    livePublishingSyncTimer = setInterval(() => {
      // Avoid interrupting admin if drawer or modal is active
      const isDrawerOpen = pubScheduleDrawer && pubScheduleDrawer.style.display === 'block';
      const isModalOpen = pubConfirmModal && pubConfirmModal.style.display === 'flex';
      if (isDrawerOpen || isModalOpen) return;

      fetchPublishingStatus();
    }, 3500);
  }

  async function fetchPublishingStatus() {
    try {
      const res = await fetch(`${API_SITE_STATUS}?t=${Date.now()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Pragma': 'no-cache', 'Cache-Control': 'no-cache' }
      });
      const data = await res.json();
      currentSitePublishing = data;
      renderPublishingUI(data);
      if (data.ha) renderHaStatusUI(data.ha);
    } catch (err) {
      console.warn('Failed to load publishing status:', err);
    }
  }

  function renderPublishingUI(data) {
    if (!pubStatusBadge) return;
    clearInterval(liveStatusCountdownTimer);

    const status = data.status || 'coming_soon';

    // Reset button active states
    [btnModeComingSoon, btnModeSchedule, btnModePublish].forEach(btn => {
      if (btn) btn.classList.remove('active');
    });

    pubStatusBadge.className = 'admin-publish-badge';

    const pubStatusBanner = document.getElementById('pub-status-banner');
    const pubBannerDot = document.getElementById('pub-banner-dot');
    const pubBannerTitle = document.getElementById('pub-banner-title');
    const pubBannerSubtitle = document.getElementById('pub-banner-subtitle');
    const pubBannerActions = document.getElementById('pub-banner-actions');

    if (pubStatusBanner) pubStatusBanner.style.display = 'flex';

    if (status === 'published' || data.is_published) {
      pubStatusBadge.classList.add('admin-publish-badge--published');
      pubStatusBadgeText.textContent = 'Live & Published';
      pubStatusDetail.textContent = 'All public visitors have unrestricted access to the live website.';
      if (btnModePublish) btnModePublish.classList.add('active');
      if (pubScheduleDrawer) pubScheduleDrawer.style.display = 'none';

      if (pubBannerDot) pubBannerDot.style.backgroundColor = '#16a34a';
      if (pubBannerTitle) pubBannerTitle.textContent = 'Website is LIVE to the Public';
      if (pubBannerSubtitle) pubBannerSubtitle.textContent = 'Visitors are viewing the full live site. You can unpublish anytime.';
      if (pubBannerActions) {
        pubBannerActions.innerHTML = `
          <button type="button" class="btn btn--outline-danger btn--sm" id="btn-quick-unpublish">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
            <span>Unpublish Website (Return to Coming Soon)</span>
          </button>
        `;
        document.getElementById('btn-quick-unpublish')?.addEventListener('click', () => {
          openPublishModal({
            status: 'coming_soon',
            eyebrow: 'Access Restriction',
            title: 'Unpublish Rockwell Website?',
            message: 'Are you sure you want to unpublish the live website?',
            impact: 'The live website will immediately be hidden from the public. All visitors will see the Coming Soon page.'
          });
        });
      }
    } else if (status === 'scheduled' && data.scheduled_at) {
      pubStatusBadge.classList.add('admin-publish-badge--scheduled');
      pubStatusBadgeText.textContent = 'Launch Scheduled';
      if (btnModeSchedule) btnModeSchedule.classList.add('active');

      const targetTime = new Date(data.scheduled_at).getTime();
      const timeFormatted = new Date(data.scheduled_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

      if (pubBannerDot) pubBannerDot.style.backgroundColor = '#3892A9';
      if (pubBannerTitle) pubBannerTitle.textContent = `Launch Armed for ${timeFormatted}`;

      if (pubBannerActions) {
        pubBannerActions.innerHTML = `
          <button type="button" class="btn btn--outline-dark btn--sm" id="btn-quick-edit-schedule">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            <span>Edit Schedule Time</span>
          </button>
          <button type="button" class="btn btn--outline-danger btn--sm" id="btn-quick-cancel-schedule">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            <span>Cancel Schedule</span>
          </button>
          <button type="button" class="btn btn--primary btn--sm" id="btn-quick-publish-now">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/><polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/></svg>
            <span>Publish Live Now</span>
          </button>
        `;

        document.getElementById('btn-quick-edit-schedule')?.addEventListener('click', () => {
          pubScheduleDrawer.style.display = 'block';
          pubDatetimeInput.min = getLocalDatetimeString(new Date());
          pubDatetimeInput.value = getLocalDatetimeString(new Date(data.scheduled_at));
          validateScheduleInput();
          pubScheduleDrawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });

        document.getElementById('btn-quick-cancel-schedule')?.addEventListener('click', () => {
          openPublishModal({
            status: 'coming_soon',
            eyebrow: 'Schedule Cancellation',
            title: 'Cancel Launch Schedule?',
            message: 'Are you sure you want to cancel the scheduled launch?',
            impact: 'The automated timer will be disarmed. The website will remain in Coming Soon mode until you schedule again or publish live.'
          });
        });

        document.getElementById('btn-quick-publish-now')?.addEventListener('click', () => {
          openPublishModal({
            status: 'published',
            eyebrow: 'Immediate Release',
            title: 'Publish Rockwell Website Live Now?',
            message: 'Override the schedule and release the live website immediately?',
            impact: 'All public visitors will have immediate unrestricted access.'
          });
        });
      }

      // Anti-tamper monotonic countdown for admin display
      const serverRemaining = typeof data.remaining_seconds === 'number'
        ? data.remaining_seconds
        : Math.max(0, Math.floor((targetTime - Date.now()) / 1000));
      const anchorPerf = performance.now();

      function updateStatusCountdown() {
        const elapsed = (performance.now() - anchorPerf) / 1000;
        const currentRemaining = Math.max(0, Math.floor(serverRemaining - elapsed));

        if (currentRemaining <= 0) {
          clearInterval(liveStatusCountdownTimer);
          fetchPublishingStatus();
          return;
        }

        const d = Math.floor(currentRemaining / 86400);
        const h = Math.floor((currentRemaining % 86400) / 3600);
        const m = Math.floor((currentRemaining % 3600) / 60);
        const s = currentRemaining % 60;

        const cdStr = `${d}d ${h}h ${m}m ${s}s`;
        pubStatusDetail.textContent = `Go-live in ${cdStr} (${timeFormatted})`;
        if (pubBannerSubtitle) pubBannerSubtitle.textContent = `Automated go-live in ${cdStr}. Public visitors currently see the live countdown splash.`;
      }

      updateStatusCountdown();
      liveStatusCountdownTimer = setInterval(updateStatusCountdown, 1000);
    } else {
      // Coming Soon
      pubStatusBadge.classList.add('admin-publish-badge--coming-soon');
      pubStatusBadgeText.textContent = 'Coming Soon Active';
      pubStatusDetail.textContent = 'Public visitors see the Coming Soon splash page.';
      if (btnModeComingSoon) btnModeComingSoon.classList.add('active');
      if (pubScheduleDrawer) pubScheduleDrawer.style.display = 'none';

      if (pubBannerDot) pubBannerDot.style.backgroundColor = '#BCA18A';
      if (pubBannerTitle) pubBannerTitle.textContent = 'Coming Soon Splash Active';
      if (pubBannerSubtitle) pubBannerSubtitle.textContent = 'The live website is locked. Public visitors only see the Coming Soon splash.';
      if (pubBannerActions) {
        pubBannerActions.innerHTML = `
          <button type="button" class="btn btn--outline-dark btn--sm" id="btn-quick-open-schedule">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            <span>Schedule Launch</span>
          </button>
          <button type="button" class="btn btn--primary btn--sm" id="btn-quick-open-publish">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/><polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/></svg>
            <span>Publish Live Now</span>
          </button>
        `;

        document.getElementById('btn-quick-open-schedule')?.addEventListener('click', () => {
          pubScheduleDrawer.style.display = 'block';
          pubDatetimeInput.min = getLocalDatetimeString(new Date());
          const defaultFuture = new Date(Date.now() + 24 * 3600 * 1000);
          pubDatetimeInput.value = getLocalDatetimeString(defaultFuture);
          validateScheduleInput();
          pubScheduleDrawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });

        document.getElementById('btn-quick-open-publish')?.addEventListener('click', () => {
          openPublishModal({
            status: 'published',
            eyebrow: 'Go-Live Authorization',
            title: 'Publish Rockwell Website Live Now?',
            message: 'Are you ready to immediately release the complete website to the public?',
            impact: 'All public visitors will have immediate unrestricted access.'
          });
        });
      }
    }
  }

  function renderHaStatusUI(ha) {
    if (!ha) return;

    const clusterBadge = document.getElementById('ha-cluster-badge');
    const clusterDot = document.getElementById('ha-cluster-dot');
    const clusterBadgeText = document.getElementById('ha-cluster-badge-text');
    const clusterDetail = document.getElementById('ha-cluster-detail');

    const neonDot = document.getElementById('ha-neon-dot');
    const neonStatus = document.getElementById('ha-neon-status');
    const neonLatency = document.getElementById('ha-neon-latency');

    const supDot = document.getElementById('ha-supabase-dot');
    const supStatus = document.getElementById('ha-supabase-status');
    const supLatency = document.getElementById('ha-supabase-latency');

    const syncPending = document.getElementById('ha-sync-pending');
    const syncLast = document.getElementById('ha-sync-last');

    const activeDb = ha.activeDatabase === 'supabase' ? 'Supabase (Secondary Active)' : 'Neon (Primary Active)';
    const state = ha.state || 'NORMAL';

    if (clusterBadge) {
      if (state === 'NORMAL') {
        clusterBadge.style.background = '#ecfdf5';
        clusterBadge.style.color = '#065f46';
        clusterBadge.style.border = '1px solid #a7f3d0';
        if (clusterDot) clusterDot.style.background = '#10b981';
        if (clusterBadgeText) clusterBadgeText.textContent = 'Cluster Normal';
      } else if (state === 'FAILOVER') {
        clusterBadge.style.background = '#fffbeb';
        clusterBadge.style.color = '#92400e';
        clusterBadge.style.border = '1px solid #fde68a';
        if (clusterDot) clusterDot.style.background = '#f59e0b';
        if (clusterBadgeText) clusterBadgeText.textContent = 'Failover Active';
      } else if (state === 'RECOVERING' || state === 'FAILBACK') {
        clusterBadge.style.background = '#eff6ff';
        clusterBadge.style.color = '#1e40af';
        clusterBadge.style.border = '1px solid #bfdbfe';
        if (clusterDot) clusterDot.style.background = '#3b82f6';
        if (clusterBadgeText) clusterBadgeText.textContent = 'Synchronizing & Recovering';
      } else {
        clusterBadge.style.background = '#fef2f2';
        clusterBadge.style.color = '#991b1b';
        clusterBadge.style.border = '1px solid #fecaca';
        if (clusterDot) clusterDot.style.background = '#ef4444';
        if (clusterBadgeText) clusterBadgeText.textContent = 'Cluster Degraded';
      }
    }

    if (clusterDetail) clusterDetail.textContent = `Active Node: ${activeDb}`;

    // Neon Node
    const neon = ha.nodes?.neon || {};
    if (neon.healthy) {
      if (neonDot) neonDot.style.background = '#10b981';
      if (neonStatus) neonStatus.textContent = 'Online';
      if (neonLatency) neonLatency.textContent = `(${neon.latencyMs ?? '--'}ms)`;
    } else {
      if (neonDot) neonDot.style.background = '#ef4444';
      if (neonStatus) neonStatus.textContent = 'Offline / Error';
      if (neonLatency) neonLatency.textContent = neon.lastError ? `(${neon.lastError.slice(0, 30)})` : '(--)';
    }

    // Supabase Node
    const supabase = ha.nodes?.supabase || {};
    if (!ha.hasSupabaseConfigured) {
      if (supDot) supDot.style.background = '#94a3b8';
      if (supStatus) supStatus.textContent = 'Not Configured (Neon Standalone)';
      if (supLatency) supLatency.textContent = '';
    } else if (supabase.healthy) {
      if (supDot) supDot.style.background = '#10b981';
      if (supStatus) supStatus.textContent = ha.activeDatabase === 'supabase' ? 'Active' : 'Standby / Synchronized';
      if (supLatency) supLatency.textContent = `(${supabase.latencyMs ?? '--'}ms)`;
    } else {
      if (supDot) supDot.style.background = '#ef4444';
      if (supStatus) supStatus.textContent = 'Offline / Error';
      if (supLatency) supLatency.textContent = supabase.lastError ? `(${supabase.lastError.slice(0, 30)})` : '(--)';
    }

    // Outbox stats
    const activeOutbox = ha.activeDatabase === 'supabase' ? ha.outbox?.supabase : ha.outbox?.neon;
    const pendingCount = activeOutbox?.pending || 0;
    if (syncPending) syncPending.textContent = `${pendingCount} pending`;
    if (syncLast) {
      syncLast.textContent = activeOutbox?.lastSync
        ? `| Last sync: ${new Date(activeOutbox.lastSync).toLocaleTimeString()}`
        : '| Continuous outbox sync';
    }
  }

  // Bind HA control buttons
  document.getElementById('btn-ha-probe')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-ha-probe');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`${API_SITE_STATUS}?action=ha-probe`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken || '' }
      });
      const data = await res.json();
      if (data.ha) renderHaStatusUI(data.ha);
    } catch (_) {} finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('btn-ha-sync')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-ha-sync');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`${API_SITE_STATUS}?action=ha-sync`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken || '' }
      });
      const data = await res.json();
      if (data.ha) renderHaStatusUI(data.ha);
    } catch (_) {} finally {
      if (btn) btn.disabled = false;
    }
  });

  // Automatically poll & sync HA cluster status every 15s while Admin Portal is visible
  setInterval(async () => {
    if (document.hidden || !csrfToken) return;
    try {
      const res = await fetch(`${API_SITE_STATUS}?action=ha-status&t=${Date.now()}`, {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.ha) renderHaStatusUI(data.ha);
    } catch (_) {}
  }, 15000);

  function validateScheduleInput() {
    if (!pubDatetimeInput) return false;

    // Dynamically lock minimum to right now
    const nowLocal = getLocalDatetimeString(new Date());
    pubDatetimeInput.min = nowLocal;

    const val = pubDatetimeInput.value;
    if (!val) {
      pubDatetimeInput.classList.remove('pub-datetime-input--invalid');
      pubDatetimeHint.textContent = 'Select a future hour to view live countdown';
      pubDatetimeHint.className = 'pub-input-hint';
      btnSaveSchedule.disabled = true;
      if (pubSchedulePreview) pubSchedulePreview.style.display = 'none';
      return false;
    }

    const selectedTime = new Date(val).getTime();
    const nowTime = Date.now();

    // STRICT RULE: past dates and elapsed hours cannot be enabled
    if (isNaN(selectedTime) || selectedTime <= nowTime) {
      pubDatetimeInput.classList.add('pub-datetime-input--invalid');
      pubDatetimeHint.textContent = '⚠️ Elapsed hours and past dates cannot be selected. Please choose a future hour.';
      pubDatetimeHint.className = 'pub-input-hint pub-input-hint--error';
      btnSaveSchedule.disabled = true;
      if (pubSchedulePreview) pubSchedulePreview.style.display = 'none';
      return false;
    }

    // Valid future date
    pubDatetimeInput.classList.remove('pub-datetime-input--invalid');
    pubDatetimeHint.textContent = 'Valid future launch schedule. Ready to arm.';
    pubDatetimeHint.className = 'pub-input-hint';
    btnSaveSchedule.disabled = false;

    // Render countdown preview chips
    const diff = selectedTime - nowTime;
    const d = Math.floor(diff / (1000 * 60 * 60 * 24));
    const h = Math.floor((diff / (1000 * 60 * 60)) % 24);
    const m = Math.floor((diff / (1000 * 60)) % 60);
    const s = Math.floor((diff / 1000) % 60);

    if (pubPreviewD) pubPreviewD.textContent = d;
    if (pubPreviewH) pubPreviewH.textContent = String(h).padStart(2, '0');
    if (pubPreviewM) pubPreviewM.textContent = String(m).padStart(2, '0');
    if (pubPreviewS) pubPreviewS.textContent = String(s).padStart(2, '0');
    if (pubSchedulePreview) pubSchedulePreview.style.display = 'flex';

    return true;
  }

  function setupPublishingListeners() {
    if (!btnModeComingSoon) return;

    // 1. Mode Button: Coming Soon
    btnModeComingSoon.addEventListener('click', () => {
      if (currentSitePublishing && currentSitePublishing.status === 'coming_soon') {
        showToast('Site is already in Coming Soon mode.', 'info');
        return;
      }
      openPublishModal({
        status: 'coming_soon',
        eyebrow: 'Private Access Control',
        title: 'Activate Coming Soon Mode?',
        message: 'Are you sure you want to lock the public website in Coming Soon mode?',
        impact: 'Public visitors will immediately see the luxury Coming Soon splash page. You and other authenticated administrators can continue previewing the live website.'
      });
    });

    // 2. Mode Button: Publish Live Now
    btnModePublish.addEventListener('click', () => {
      if (currentSitePublishing && currentSitePublishing.status === 'published') {
        showToast('Rockwell website is already live and public.', 'info');
        return;
      }
      openPublishModal({
        status: 'published',
        eyebrow: 'Go-Live Authorization',
        title: 'Publish Rockwell Website Live Now?',
        message: 'Are you ready to immediately release the complete Rockwell Tax & Digital Strategies Inc. website to the public?',
        impact: 'All public visitors across the web will have immediate, unrestricted access to all pages, services, tax intake forms, and bookkeeping tools.'
      });
    });

    // 3. Mode Button: Schedule Launch
    btnModeSchedule.addEventListener('click', () => {
      const isDrawerOpen = pubScheduleDrawer.style.display === 'block';
      if (isDrawerOpen) {
        pubScheduleDrawer.style.display = 'none';
      } else {
        pubScheduleDrawer.style.display = 'block';
        // Set dynamic min to now
        pubDatetimeInput.min = getLocalDatetimeString(new Date());

        if (currentSitePublishing && currentSitePublishing.status === 'scheduled' && currentSitePublishing.scheduled_at) {
          pubDatetimeInput.value = getLocalDatetimeString(new Date(currentSitePublishing.scheduled_at));
        } else {
          // Default to +24 hours
          const defaultFuture = new Date(Date.now() + 24 * 3600 * 1000);
          pubDatetimeInput.value = getLocalDatetimeString(defaultFuture);
        }
        validateScheduleInput();
      }
    });

    // 4. Schedule Input validation (strict past-hour prevention)
    pubDatetimeInput.addEventListener('input', validateScheduleInput);
    pubDatetimeInput.addEventListener('change', validateScheduleInput);
    pubDatetimeInput.addEventListener('focus', () => {
      pubDatetimeInput.min = getLocalDatetimeString(new Date());
    });

    // 5. Preset Pills (+24h, +3d, +1w, +2w)
    pubPresetPills.forEach(pill => {
      pill.addEventListener('click', () => {
        const hours = parseInt(pill.getAttribute('data-hours'), 10) || 24;
        const target = new Date(Date.now() + hours * 3600 * 1000);
        pubDatetimeInput.value = getLocalDatetimeString(target);
        validateScheduleInput();
      });
    });

    // 6. Confirm & Arm Launch Schedule
    btnSaveSchedule.addEventListener('click', async () => {
      if (!validateScheduleInput()) {
        showToast('Cannot schedule launch in the past. Please select a future date and time.', 'error');
        return;
      }

      const scheduledIso = new Date(pubDatetimeInput.value).toISOString();
      btnSaveSchedule.disabled = true;
      btnSaveSchedule.innerHTML = '<span>Arming Schedule...</span>';

      try {
        const res = await fetch(API_SITE_STATUS, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken || ''
          },
          body: JSON.stringify({
            status: 'scheduled',
            scheduled_at: scheduledIso
          })
        });

        const data = await res.json();
        if (res.ok && data.success) {
          showToast(data.message || 'Launch schedule successfully armed!', 'success');
          pubScheduleDrawer.style.display = 'none';
          fetchPublishingStatus();
        } else {
          showToast(data.error || 'Failed to update schedule.', 'error');
        }
      } catch (err) {
        showToast('Network error while saving schedule.', 'error');
      } finally {
        btnSaveSchedule.disabled = false;
        btnSaveSchedule.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg><span>Confirm &amp; Arm Launch Schedule</span>';
      }
    });

    // 7. Cancel Schedule Drawer
    btnCancelSchedule.addEventListener('click', () => {
      pubScheduleDrawer.style.display = 'none';
    });

    // 8. Confirmation Modal events
    btnClosePubModal?.addEventListener('click', closePublishModal);
    btnCancelPubModal?.addEventListener('click', closePublishModal);
    pubConfirmModal?.addEventListener('click', (e) => {
      if (e.target === pubConfirmModal) closePublishModal();
    });

    btnExecutePubModal?.addEventListener('click', async () => {
      if (!pendingPublishingAction) return;

      const { status } = pendingPublishingAction;
      btnExecutePubModal.disabled = true;
      btnExecutePubModal.textContent = 'Applying Changes...';

      try {
        const res = await fetch(API_SITE_STATUS, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken || ''
          },
          body: JSON.stringify({ status })
        });

        const data = await res.json();
        if (res.ok && data.success) {
          showToast(data.message, 'success');
          closePublishModal();
          fetchPublishingStatus();
        } else {
          showToast(data.error || 'Failed to update status.', 'error');
        }
      } catch (err) {
        showToast('Network error while updating status.', 'error');
      } finally {
        btnExecutePubModal.disabled = false;
        btnExecutePubModal.textContent = 'Confirm & Apply';
      }
    });
  }

  // Run on load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
