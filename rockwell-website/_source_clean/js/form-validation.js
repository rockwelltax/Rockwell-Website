/* ============================================================
   ROCKWELL — Client-side Form Validation, Turnstile & Follow-Up UX
   ============================================================ */

(function () {
  'use strict';

  const FORMATTED_SSN_REGEX = /\b\d{3}[-\s]\d{2}[-\s]\d{4}\b/;
  const LABELED_SSN_REGEX = /\b(?:ssn|social\s*security|itin|tax\s*id|ein)[\s:#=-]*\d[\d\s-]{7,11}\b/i;
  const RAW_9DIGIT_SSN_REGEX = /\b(?!000|666|9\d{2})\d{3}(?!00)\d{2}(?!0000)\d{4}\b/;

  let serverFormToken = null;
  let activeSecurityMode = 'captcha';
  let activeTurnstileSiteKey = null;
  let followUpEmailAddress = 'info@rockwelltaxdigital.com';
  const turnstileWidgets = new Map();
  const captchaWidgets = new Map();

  function isSsnLike(val, isPhoneField) {
    const s = String(val || '');
    if (!s) return false;
    if (FORMATTED_SSN_REGEX.test(s) || LABELED_SSN_REGEX.test(s)) return true;
    if (!isPhoneField && RAW_9DIGIT_SSN_REGEX.test(s)) return true;
    return false;
  }

  function isValidEmail(val) {
    return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(val.trim());
  }

  // Phone: digits plus standard separators only ( + ( ) - . space )
  const PHONE_ALLOWED_CHARS = /[^0-9+()\-.\s]/g;
  // Person name: letters (incl. accents), spaces, period, apostrophe, hyphen, comma
  const NAME_ALLOWED_CHARS = /[^A-Za-zÀ-ÖØ-öø-ÿĀ-ž\s.'\-,]/g;

  function isValidPhone(val) {
    const s = String(val || '').trim();
    if (!/^\+?[0-9()\-.\s]+$/.test(s)) return false;
    if ((s.match(/\+/g) || []).length > 1) return false;
    const digits = s.replace(/\D/g, '');
    return digits.length >= 7 && digits.length <= 15;
  }

  function isValidPersonName(val) {
    const s = String(val || '').trim();
    if (s.length < 2 || s.length > 100) return false;
    if (!/[A-Za-zÀ-ÖØ-öø-ÿĀ-ž]/.test(s)) return false;
    return !/[^A-Za-zÀ-ÖØ-öø-ÿĀ-ž\s.'\-,]/.test(s);
  }

  // Live input masks: block invalid characters as the user types or pastes
  function attachInputMask(field, disallowedRegex, maxLen) {
    if (field.dataset.rwMasked === 'true') return;
    field.dataset.rwMasked = 'true';
    if (maxLen) field.setAttribute('maxlength', String(maxLen));
    field.addEventListener('input', function () {
      const cleaned = field.value.replace(disallowedRegex, '');
      if (cleaned !== field.value) {
        const pos = field.selectionStart;
        const diff = field.value.length - cleaned.length;
        field.value = cleaned;
        try { field.setSelectionRange(Math.max(0, pos - diff), Math.max(0, pos - diff)); } catch (_) {}
      }
    });
  }

  function applyFieldMasks(form) {
    form.querySelectorAll('input[type="tel"], input[name="phone"]').forEach(function (f) {
      f.setAttribute('inputmode', 'tel');
      attachInputMask(f, PHONE_ALLOWED_CHARS, 20);
    });
    form.querySelectorAll('input[name="fullName"]').forEach(function (f) {
      attachInputMask(f, NAME_ALLOWED_CHARS, 100);
    });
    form.querySelectorAll('input[name="practiceName"]').forEach(function (f) {
      f.setAttribute('maxlength', '120');
    });
    form.querySelectorAll('input[type="email"]').forEach(function (f) {
      f.setAttribute('maxlength', '254');
      f.setAttribute('inputmode', 'email');
      f.addEventListener('input', function () {
        const cleaned = f.value.replace(/\s/g, '');
        if (cleaned !== f.value) f.value = cleaned;
      });
    });
    form.querySelectorAll('input[name="manualCity"], input[name="additionalStates"], input[name="volume"]').forEach(function (f) {
      f.setAttribute('maxlength', '150');
    });
  }

  function showError(field, msg) {
    clearError(field);
    field.setAttribute('aria-invalid', 'true');
    const err = document.createElement('span');
    err.className = 'field-error';
    err.setAttribute('role', 'alert');
    err.id = (field.id || field.name) + '-error';
    err.textContent = msg;
    field.setAttribute('aria-describedby', err.id);
    const anchor = field._rwComboWrap || field;
    anchor.parentNode.insertBefore(err, anchor.nextSibling);
    field.classList.add('is-invalid');
    if (field._rwComboTrigger) {
      field._rwComboTrigger.classList.remove('is-valid');
      field._rwComboTrigger.classList.add('is-invalid');
    }
  }

  function clearError(field) {
    field.setAttribute('aria-invalid', 'false');
    field.classList.remove('is-invalid');
    field.classList.remove('is-valid');
    if (field._rwComboTrigger) {
      field._rwComboTrigger.classList.remove('is-invalid');
      field._rwComboTrigger.classList.remove('is-valid');
    }
    const existing = document.getElementById((field.id || field.name) + '-error');
    if (existing) existing.remove();
    field.removeAttribute('aria-describedby');
  }

  function markValid(field) {
    clearError(field);
    field.classList.add('is-valid');
    if (field._rwComboTrigger) {
      field._rwComboTrigger.classList.add('is-valid');
    }
  }

  function validateField(field) {
    if (field.name === '_hp' || field.name === 'website_url') return true;
    if (field.disabled) {
      clearError(field);
      return true;
    }

    const val = field.value.trim();
    const type = field.type;
    const required = field.hasAttribute('required');
    const isPhone = type === 'tel' || field.name === 'phone';

    if (required && !val) {
      showError(field, 'This field is required.');
      return false;
    }

    // Strict SSN rejection: warn & reject rather than silently mutating submitted text
    if (val && isSsnLike(val, isPhone)) {
      showError(
        field,
        'Please remove any Social Security Number (SSN) or Tax ID before submitting.'
      );
      return false;
    }

    if (type === 'email' && val && !isValidEmail(val)) {
      showError(field, 'Please enter a valid email address.');
      return false;
    }

    if (isPhone && val && !isValidPhone(val)) {
      showError(field, 'Please enter a valid phone number using numbers only (7–15 digits).');
      return false;
    }

    if (field.name === 'fullName' && val && !isValidPersonName(val)) {
      showError(field, 'Please enter a valid name (letters only, at least 2 characters).');
      return false;
    }

    if (field.name === 'practiceName' && val) {
      if (val.length < 2 || !/[a-zA-Z]/.test(val)) {
        showError(field, 'Please enter a valid firm or practice name.');
        return false;
      }
    }

    if (field.name === 'message' && required && val && val.length < 4) {
      showError(field, 'Please enter a brief description of how we can help.');
      return false;
    }

    markValid(field);
    return true;
  }

  function validateRadioGroup(name, form) {
    const radios = form.querySelectorAll(`input[name="${name}"]`);
    const checked = Array.from(radios).some((r) => r.checked);
    const container = radios[0] ? radios[0].closest('.form-radio-group') : null;

    const oldErr = form.querySelector(`.field-error[data-group="${name}"]`);
    if (oldErr) oldErr.remove();

    if (!checked && container) {
      const err = document.createElement('span');
      err.className = 'field-error';
      err.setAttribute('role', 'alert');
      err.setAttribute('data-group', name);
      err.textContent = 'Please select an option.';
      container.appendChild(err);
      return false;
    }
    return true;
  }

  /* ── Built-in Cryptographic SVG CAPTCHA Widget Renderer ── */
  function renderBuiltinCaptchaWidget(container, formAction, initialCaptcha) {
    const form = container.closest('form');
    container.innerHTML = '';

    const card = document.createElement('div');
    card.className = 'rw-captcha-card';
    card.style.cssText =
      'background: #FFFFFF; border: 1px solid #D2E1E6; border-radius: 10px; padding: 0.85rem 1rem; box-shadow: 0 2px 8px rgba(30, 107, 123, 0.06); max-width: 440px;';

    const header = document.createElement('div');
    header.style.cssText =
      'display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.65rem; gap: 0.5rem;';

    const titleWrap = document.createElement('div');
    titleWrap.style.cssText =
      'display: inline-flex; align-items: center; gap: 0.45rem; font-size: 0.84rem; font-weight: 600; color: #29211D;';
    titleWrap.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2L4 5.5V11.5C4 16.8 7.4 21.6 12 23C16.6 21.6 20 16.8 20 11.5V5.5L12 2Z" fill="#E8F4F6" stroke="#1E6B7B" stroke-width="1.8"/><path d="M8.5 12.2L10.9 14.6L15.8 9.7" stroke="#1E6B7B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<span>Security Verification <span style="color:#C53B27;" aria-hidden="true">*</span></span>';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.setAttribute('aria-label', 'Generate a new security verification code');
    refreshBtn.style.cssText =
      'background: #F2F8FA; border: 1px solid #C8DCE2; color: #1E6B7B; border-radius: 6px; padding: 0.25rem 0.6rem; font-size: 0.76rem; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 0.3rem; transition: background 0.15s ease;';
    refreshBtn.textContent = '↻ New Code';

    header.appendChild(titleWrap);
    header.appendChild(refreshBtn);

    const bodyRow = document.createElement('div');
    bodyRow.style.cssText =
      'display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center;';

    const imgEl = document.createElement('img');
    imgEl.alt = 'Security verification characters';
    imgEl.title = 'Click to load a new code';
    imgEl.style.cssText =
      'width: 186px; height: 52px; border-radius: 6px; border: 1px solid #C8DCE2; background: #EFF6F8; cursor: pointer; flex-shrink: 0; display: block; user-select: none;';
    if (initialCaptcha && initialCaptcha.svgDataUri) {
      imgEl.src = initialCaptcha.svgDataUri;
    }

    const inputWrap = document.createElement('div');
    inputWrap.style.cssText = 'flex: 1 1 165px; position: relative;';

    const inputEl = document.createElement('input');
    inputEl.type = 'text';
    inputEl.setAttribute('data-captcha-input', 'true');
    inputEl.maxLength = 5;
    inputEl.autocomplete = 'off';
    inputEl.autocapitalize = 'characters';
    inputEl.spellcheck = false;
    inputEl.placeholder = 'Enter 5 characters';
    inputEl.setAttribute('aria-label', 'Enter the 5 characters shown in the security image');
    inputEl.style.cssText =
      'width: 100%; height: 52px; padding: 0 2.2rem 0 0.85rem; border: 1.5px solid #CBD5E1; border-radius: 6px; font-size: 1rem; font-weight: 700; letter-spacing: 0.18em; color: #29211D; background: #FAFAFA; box-sizing: border-box; text-transform: uppercase; outline: none; transition: border-color 0.15s ease, background 0.15s ease;';

    const statusBadge = document.createElement('span');
    statusBadge.setAttribute('aria-hidden', 'true');
    statusBadge.style.cssText =
      'position: absolute; right: 0.7rem; top: 50%; transform: translateY(-50%); font-size: 0.95rem; color: #1E6B7B; font-weight: 700; display: none; pointer-events: none;';
    statusBadge.textContent = '✓';

    inputWrap.appendChild(inputEl);
    inputWrap.appendChild(statusBadge);

    bodyRow.appendChild(imgEl);
    bodyRow.appendChild(inputWrap);

    const footer = document.createElement('div');
    footer.style.cssText =
      'display: flex; justify-content: flex-start; align-items: center; margin-top: 0.5rem; font-size: 0.73rem; color: #64748B;';
    footer.innerHTML =
      '<span>Type the 5 characters above (not case-sensitive)</span>';

    card.appendChild(header);
    card.appendChild(bodyRow);
    card.appendChild(footer);
    container.appendChild(card);

    const state = {
      container: container,
      formAction: formAction,
      token: (initialCaptcha && initialCaptcha.challengeToken) || '',
      imgEl: imgEl,
      inputEl: inputEl,
      refresh: async function () {
        refreshBtn.disabled = true;
        refreshBtn.textContent = 'Loading…';
        try {
          const r = await fetch(
            '/api/inquiries?action=captcha&formAction=' + encodeURIComponent(formAction),
            { method: 'GET', credentials: 'same-origin', cache: 'no-store' }
          );
          if (r && r.ok) {
            const d = await r.json();
            if (d && d.captcha) {
              state.token = d.captcha.challengeToken || '';
              if (d.captcha.svgDataUri) {
                imgEl.src = d.captcha.svgDataUri;
              }
              inputEl.value = '';
              inputEl.style.borderColor = '#CBD5E1';
              inputEl.style.background = '#FAFAFA';
              statusBadge.style.display = 'none';
            }
          }
        } catch (_) {
        } finally {
          refreshBtn.disabled = false;
          refreshBtn.textContent = '↻ New Code';
        }
      }
    };

    inputEl.addEventListener('input', function () {
      const cleaned = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
      if (this.value !== cleaned) {
        this.value = cleaned;
      }
      if (cleaned.length === 5) {
        this.style.borderColor = '#1E6B7B';
        this.style.background = '#FFFFFF';
        statusBadge.style.display = 'inline';
        clearSubmitError(form);
      } else {
        this.style.borderColor = '#CBD5E1';
        this.style.background = '#FAFAFA';
        statusBadge.style.display = 'none';
      }
    });

    refreshBtn.addEventListener('click', function () {
      state.refresh().then(function () {
        inputEl.focus();
      });
    });

    imgEl.addEventListener('click', function () {
      state.refresh().then(function () {
        inputEl.focus();
      });
    });

    if (form) {
      captchaWidgets.set(form, state);
    }

    if (!state.token) {
      state.refresh();
    }
  }

  /* ── Initialize Signed Form Config, HttpOnly Device Cookie & Security Challenge ── */
  async function initSecurityConfig() {
    const containers = document.querySelectorAll('[data-turnstile-container]');
    const primaryAction = containers[0]
      ? containers[0].getAttribute('data-turnstile-action') || 'contact_inquiry'
      : 'contact_inquiry';

    let initialCaptcha = null;
    try {
      const res = await fetch(
        '/api/inquiries?action=config&formAction=' + encodeURIComponent(primaryAction),
        {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store'
        }
      );
      if (res && res.ok) {
        const cfg = await res.json();
        if (cfg.formToken) serverFormToken = cfg.formToken;
        if (cfg.securityMode) activeSecurityMode = cfg.securityMode;
        if (cfg.turnstileSiteKey) activeTurnstileSiteKey = cfg.turnstileSiteKey;
        if (cfg.captcha) initialCaptcha = cfg.captcha;
        if (cfg.followUpEmail) followUpEmailAddress = cfg.followUpEmail;
      }
    } catch (_) {}

    if (!containers.length) return;

    if (activeSecurityMode === 'turnstile' && activeTurnstileSiteKey) {
      try {
        if (!window.turnstile) {
          await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.defer = true;
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
          });
        }

        if (window.turnstile && typeof window.turnstile.render === 'function') {
          containers.forEach(function (container) {
            const form = container.closest('form');
            const action = container.getAttribute('data-turnstile-action') || 'contact_inquiry';
            const widgetId = window.turnstile.render(container, {
              sitekey: activeTurnstileSiteKey,
              action: action,
              theme: 'light',
              'error-callback': function () {
                // If Cloudflare Turnstile fails to initialize (e.g. unlisted preview domain or stale sitekey),
                // seamlessly fall back to Rockwell's HMAC-signed SVG CAPTCHA instead of showing a broken box
                if (form) turnstileWidgets.delete(form);
                renderBuiltinCaptchaWidget(container, action, null);
                return true;
              }
            });
            if (form && widgetId !== undefined) {
              turnstileWidgets.set(form, widgetId);
            }
          });
          return;
        }
      } catch (_) {}
    }

    // Default / Production Built-in Cryptographic SVG CAPTCHA
    containers.forEach(function (container, idx) {
      const action = container.getAttribute('data-turnstile-action') || 'contact_inquiry';
      renderBuiltinCaptchaWidget(container, action, idx === 0 ? initialCaptcha : null);
    });
  }

  /* ── Searchable Combo Box with Country Flag Support ── */
  const openComboInstances = new Set();

  function injectComboStyles() {
    if (document.getElementById('rw-combobox-styles')) return;
    const style = document.createElement('style');
    style.id = 'rw-combobox-styles';
    style.textContent = [
      '.rw-cb-wrap{position:relative;width:100%;font-family:inherit;}',
      '.rw-cb-native{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important;opacity:0!important;pointer-events:none!important;}',
      '.rw-cb-trigger{width:100%;min-height:48px;padding:0.68rem 2.4rem 0.68rem 0.95rem;background:#FFFFFF;border:1.5px solid var(--color-border,#D6CFC7);border-radius:8px;font-family:inherit;font-size:0.9375rem;line-height:1.35;color:var(--color-brown,#29211D);text-align:left;cursor:pointer;display:flex;align-items:center;gap:0.6rem;position:relative;box-sizing:border-box;transition:border-color 0.18s ease,box-shadow 0.18s ease,background-color 0.18s ease;}',
      '.rw-cb-trigger.is-placeholder{color:var(--color-text-muted,#7A7068);}',
      '.rw-cb-trigger:hover:not(:disabled){border-color:#B5ABA0;}',
      '.rw-cb-trigger:focus-visible,.rw-cb-wrap.is-open .rw-cb-trigger{outline:none;border-color:var(--color-teal,#1E6B7B);box-shadow:0 0 0 3px rgba(30,107,123,0.14);background:#FFFFFF;}',
      '.rw-cb-trigger:disabled{background:#F4F1ED;color:#9A9087;cursor:not-allowed;opacity:0.8;}',
      '.rw-cb-trigger.is-invalid{border-color:#C53B27!important;}',
      '.rw-cb-trigger.is-valid{border-color:var(--color-teal,#1E6B7B);}',
      '.rw-cb-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;}',
      '.rw-cb-flag{width:21px;height:15px;object-fit:cover;border-radius:2px;box-shadow:0 0 0 1px rgba(0,0,0,0.14);flex-shrink:0;display:inline-block;background:#EAECEF;}',
      '.rw-cb-chevron{position:absolute;right:0.85rem;top:50%;transform:translateY(-50%);width:16px;height:16px;color:#6B625B;pointer-events:none;transition:transform 0.18s ease;}',
      '.rw-cb-wrap.is-open .rw-cb-chevron{transform:translateY(-50%) rotate(180deg);color:var(--color-teal,#1E6B7B);}',
      '.rw-cb-panel{position:absolute;top:calc(100% + 5px);left:0;right:0;z-index:1200;background:#FFFFFF;border:1px solid #CFDCE0;border-radius:10px;box-shadow:0 12px 30px rgba(25,33,38,0.16);overflow:hidden;display:none;}',
      '.rw-cb-wrap.is-open .rw-cb-panel{display:block;}',
      '.rw-cb-search-row{padding:0.55rem 0.65rem;border-bottom:1px solid #E6ECEF;background:#F8FAFB;display:flex;align-items:center;gap:0.45rem;}',
      '.rw-cb-search-icon{width:15px;height:15px;color:#64748B;flex-shrink:0;}',
      '.rw-cb-search-input{width:100%;border:1px solid #CBD5E1;border-radius:6px;padding:0.42rem 0.65rem;font-family:inherit;font-size:0.85rem;color:#29211D;background:#FFFFFF;outline:none;box-sizing:border-box;}',
      '.rw-cb-search-input:focus{border-color:var(--color-teal,#1E6B7B);box-shadow:0 0 0 2px rgba(30,107,123,0.12);}',
      '.rw-cb-list{max-height:235px;overflow-y:auto;margin:0;padding:0.3rem 0;list-style:none;}',
      '.rw-cb-group{padding:0.42rem 0.85rem 0.2rem;font-size:0.69rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#64748B;user-select:none;}',
      '.rw-cb-item{padding:0.5rem 0.85rem;font-size:0.885rem;color:#29211D;cursor:pointer;display:flex;align-items:center;gap:0.6rem;transition:background-color 0.1s ease;}',
      '.rw-cb-item:hover,.rw-cb-item.is-active{background:#EDF6F8;color:#155263;}',
      '.rw-cb-item.is-selected{background:#E2F1F5;color:#155263;font-weight:600;}',
      '.rw-cb-item-text{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.rw-cb-check{font-size:0.82rem;color:var(--color-teal,#1E6B7B);font-weight:700;flex-shrink:0;}',
      '.rw-cb-empty{padding:0.85rem;text-align:center;font-size:0.84rem;color:#64748B;}',
      '.rw-cb-more{padding:0.45rem 0.85rem;text-align:center;font-size:0.75rem;color:#64748B;background:#F8FAFB;border-top:1px solid #EDF2F4;}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function createFlagImg(isoCode) {
    if (!isoCode || !/^[A-Za-z]{2}$/.test(isoCode)) return null;
    const lower = isoCode.toLowerCase();
    const img = document.createElement('img');
    img.className = 'rw-cb-flag';
    img.src = 'https://flagcdn.com/w40/' + lower + '.png';
    img.srcset = 'https://flagcdn.com/w80/' + lower + '.png 2x';
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    return img;
  }

  function enhanceSelectWithSearch(select) {
    if (!select || select._rwComboWrap) return;
    injectComboStyles();

    const isCountry =
      select.id === 'loc-country' || select.name === 'countryCode';

    const wrap = document.createElement('div');
    wrap.className = 'rw-cb-wrap';
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.classList.add('rw-cb-native');
    select.tabIndex = -1;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'rw-cb-trigger is-placeholder';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const triggerFlagSlot = document.createElement('span');
    triggerFlagSlot.style.display = 'none';
    const triggerLabel = document.createElement('span');
    triggerLabel.className = 'rw-cb-label';
    const chevron = document.createElement('span');
    chevron.className = 'rw-cb-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML =
      '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 7.5 10 12.5 15 7.5"/></svg>';

    trigger.appendChild(triggerFlagSlot);
    trigger.appendChild(triggerLabel);
    trigger.appendChild(chevron);

    const panel = document.createElement('div');
    panel.className = 'rw-cb-panel';

    const searchRow = document.createElement('div');
    searchRow.className = 'rw-cb-search-row';
    searchRow.innerHTML =
      '<svg class="rw-cb-search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><line x1="12.5" y1="12.5" x2="17" y2="17"/></svg>';

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'rw-cb-search-input';
    searchInput.setAttribute('data-cb-search', 'true');
    searchInput.autocomplete = 'off';
    searchInput.spellcheck = false;
    searchInput.placeholder = isCountry ? 'Search country…' : 'Type to search…';
    searchInput.setAttribute('aria-label', 'Filter options');
    searchRow.appendChild(searchInput);

    const listEl = document.createElement('ul');
    listEl.className = 'rw-cb-list';
    listEl.setAttribute('role', 'listbox');

    panel.appendChild(searchRow);
    panel.appendChild(listEl);

    wrap.appendChild(trigger);
    wrap.appendChild(panel);

    select._rwComboWrap = wrap;
    select._rwComboTrigger = trigger;

    let activeIndex = -1;
    let renderedSelectable = [];

    function readOptionsSnapshot() {
      const items = [];
      let placeholderText = 'Select…';

      Array.from(select.children).forEach(function (node) {
        if (node.tagName === 'OPTGROUP') {
          const groupLabel = node.label || '';
          Array.from(node.children).forEach(function (opt) {
            if (opt.tagName !== 'OPTION') return;
            if (!opt.value && opt.disabled) {
              placeholderText = opt.textContent.trim() || placeholderText;
              return;
            }
            if (!opt.value) {
              placeholderText = opt.textContent.trim() || placeholderText;
              return;
            }
            items.push({
              value: opt.value,
              label: opt.textContent.trim(),
              group: groupLabel,
              disabled: opt.disabled
            });
          });
        } else if (node.tagName === 'OPTION') {
          if (!node.value) {
            placeholderText = node.textContent.trim() || placeholderText;
            return;
          }
          items.push({
            value: node.value,
            label: node.textContent.trim(),
            group: '',
            disabled: node.disabled
          });
        }
      });

      return { items: items, placeholderText: placeholderText };
    }

    function syncTriggerFromSelect() {
      trigger.disabled = select.disabled;
      const snap = readOptionsSnapshot();
      const currentVal = select.value;
      const selectedOpt = currentVal
        ? Array.from(select.options).find((o) => o.value === currentVal)
        : null;

      triggerFlagSlot.innerHTML = '';
      if (selectedOpt && selectedOpt.value) {
        triggerLabel.textContent = selectedOpt.textContent.trim();
        trigger.classList.remove('is-placeholder');
        if (isCountry) {
          const flag = createFlagImg(selectedOpt.value);
          if (flag) {
            triggerFlagSlot.appendChild(flag);
            triggerFlagSlot.style.display = 'inline-flex';
          } else {
            triggerFlagSlot.style.display = 'none';
          }
        } else {
          triggerFlagSlot.style.display = 'none';
        }
      } else {
        triggerLabel.textContent = snap.placeholderText;
        trigger.classList.add('is-placeholder');
        triggerFlagSlot.style.display = 'none';
      }
    }

    function renderList(query) {
      const q = String(query || '').trim().toLowerCase();
      const snap = readOptionsSnapshot();
      const currentVal = select.value;
      listEl.innerHTML = '';
      renderedSelectable = [];
      activeIndex = -1;

      const matches = snap.items.filter(function (it) {
        if (it.disabled) return false;
        if (!q) return true;
        if (it.label.toLowerCase().includes(q)) return true;
        if (isCountry && it.value.toLowerCase().includes(q)) return true;
        return false;
      });

      if (matches.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'rw-cb-empty';
        empty.textContent = 'No matching results found';
        listEl.appendChild(empty);
        return;
      }

      const MAX_VISIBLE = 160;
      const slice = matches.slice(0, MAX_VISIBLE);
      // Ensure __OTHER__ stays accessible at the bottom when truncated
      if (matches.length > MAX_VISIBLE) {
        const otherItem = matches.find((m) => m.value === '__OTHER__');
        if (otherItem && !slice.includes(otherItem)) {
          slice.push(otherItem);
        }
      }

      let lastGroup = null;
      const frag = document.createDocumentFragment();

      slice.forEach(function (item) {
        if (!q && item.group && item.group !== lastGroup) {
          lastGroup = item.group;
          const gEl = document.createElement('li');
          gEl.className = 'rw-cb-group';
          gEl.textContent = item.group;
          frag.appendChild(gEl);
        }

        const li = document.createElement('li');
        li.className = 'rw-cb-item' + (item.value === currentVal ? ' is-selected' : '');
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', item.value === currentVal ? 'true' : 'false');
        li.dataset.value = item.value;

        if (isCountry) {
          const flag = createFlagImg(item.value);
          if (flag) li.appendChild(flag);
        }

        const txt = document.createElement('span');
        txt.className = 'rw-cb-item-text';
        txt.textContent = item.label;
        li.appendChild(txt);

        if (item.value === currentVal) {
          const chk = document.createElement('span');
          chk.className = 'rw-cb-check';
          chk.textContent = '✓';
          li.appendChild(chk);
        }

        const idx = renderedSelectable.length;
        renderedSelectable.push({ el: li, value: item.value });

        li.addEventListener('mousedown', function (e) {
          e.preventDefault();
          chooseValue(item.value);
        });
        li.addEventListener('mouseenter', function () {
          setActiveItem(idx, false);
        });

        frag.appendChild(li);
      });

      if (matches.length > MAX_VISIBLE) {
        const hint = document.createElement('li');
        hint.className = 'rw-cb-more';
        hint.textContent =
          'Showing ' + MAX_VISIBLE + ' of ' + matches.length + ' — type above to narrow results';
        frag.appendChild(hint);
      }

      listEl.appendChild(frag);
    }

    function setActiveItem(idx, scroll) {
      if (idx < 0 || idx >= renderedSelectable.length) return;
      renderedSelectable.forEach(function (entry, i) {
        entry.el.classList.toggle('is-active', i === idx);
      });
      activeIndex = idx;
      if (scroll) {
        renderedSelectable[idx].el.scrollIntoView({ block: 'nearest' });
      }
    }

    function chooseValue(val) {
      select.value = val;
      syncTriggerFromSelect();
      closeDropdown();
      select.dispatchEvent(new Event('change', { bubbles: true }));
      select.dispatchEvent(new Event('blur', { bubbles: true }));
      trigger.focus();
    }

    function openDropdown() {
      if (select.disabled) return;
      openComboInstances.forEach(function (closeFn) {
        if (closeFn !== closeDropdown) closeFn();
      });
      openComboInstances.add(closeDropdown);
      wrap.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      searchInput.value = '';
      renderList('');

      const isCoarsePointer =
        window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (!isCoarsePointer) {
        setTimeout(function () {
          searchInput.focus();
        }, 10);
      }
    }

    function closeDropdown() {
      if (!wrap.classList.contains('is-open')) return;
      wrap.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      openComboInstances.delete(closeDropdown);
    }

    trigger.addEventListener('click', function () {
      if (wrap.classList.contains('is-open')) {
        closeDropdown();
      } else {
        openDropdown();
      }
    });

    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDropdown();
      }
    });

    searchInput.addEventListener('input', function () {
      renderList(this.value);
      if (renderedSelectable.length > 0) {
        setActiveItem(0, false);
      }
    });

    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = Math.min(activeIndex + 1, renderedSelectable.length - 1);
        setActiveItem(next, true);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = Math.max(activeIndex - 1, 0);
        setActiveItem(prev, true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (activeIndex >= 0 && renderedSelectable[activeIndex]) {
          chooseValue(renderedSelectable[activeIndex].value);
        } else if (renderedSelectable.length === 1) {
          chooseValue(renderedSelectable[0].value);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeDropdown();
        trigger.focus();
      }
    });

    // Support <label for="..."> clicking
    if (select.id) {
      const assocLabel = document.querySelector('label[for="' + select.id + '"]');
      if (assocLabel) {
        assocLabel.addEventListener('click', function (e) {
          e.preventDefault();
          if (!select.disabled) {
            trigger.focus();
            openDropdown();
          }
        });
      }
    }

    select.addEventListener('change', syncTriggerFromSelect);

    const observer = new MutationObserver(function () {
      syncTriggerFromSelect();
      if (wrap.classList.contains('is-open')) {
        renderList(searchInput.value);
      }
    });
    observer.observe(select, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled']
    });

    syncTriggerFromSelect();
  }

  document.addEventListener('mousedown', function (e) {
    if (openComboInstances.size === 0) return;
    if (!e.target.closest('.rw-cb-wrap')) {
      Array.from(openComboInstances).forEach(function (closeFn) {
        closeFn();
      });
    }
  });

  /* ── Init a form ── */
  function initForm(form) {
    if (!form || form.dataset.rwInitialized === 'true') return;
    form.dataset.rwInitialized = 'true';

    // Upgrade all <select class="form-select"> into searchable combo boxes
    form.querySelectorAll('select.form-select').forEach(enhanceSelectWithSearch);

    // Strict live input masks (phone = numbers only, name = letters only, etc.)
    applyFieldMasks(form);

    const textFields = form.querySelectorAll(
      'input[type="text"]:not([name="_hp"]):not([name="website_url"]):not([data-captcha-input]):not([data-cb-search]), input[type="email"], input[type="tel"], textarea, select'
    );

    const ssnAlert =
      form.querySelector('#ssn-alert, #contact-ssn-alert, #firm-ssn-alert') ||
      document.getElementById('ssn-alert') ||
      document.getElementById('contact-ssn-alert') ||
      document.getElementById('firm-ssn-alert');

    textFields.forEach(function (field) {
      field.addEventListener('blur', function () {
        validateField(field);
      });
      if (field.tagName === 'SELECT') {
        field.addEventListener('change', function () {
          validateField(field);
        });
      }
      field.addEventListener('input', function () {
        const isPhone = field.type === 'tel' || field.name === 'phone';
        if (isSsnLike(field.value, isPhone)) {
          if (ssnAlert) ssnAlert.style.display = 'block';
        } else if (ssnAlert) {
          ssnAlert.style.display = 'none';
        }
        if (field.classList.contains('is-invalid')) validateField(field);
      });
    });

    form.querySelectorAll('input[name="selfEmployed"], select[name="subject"]').forEach(function (el) {
      el.addEventListener('change', function () {
        clearSubmitError(form);
      });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      let valid = true;

      textFields.forEach(function (field) {
        if (!validateField(field)) valid = false;
      });

      const radioGroupNames = new Set();
      form.querySelectorAll('input[type="radio"][required]').forEach(function (r) {
        radioGroupNames.add(r.name);
      });
      radioGroupNames.forEach(function (name) {
        if (!validateRadioGroup(name, form)) valid = false;
      });

      if (!valid) {
        const firstInvalid = form.querySelector('.is-invalid');
        const firstErr = firstInvalid || form.querySelector('.field-error');
        if (firstErr) {
          const target =
            (firstInvalid && firstInvalid._rwComboTrigger) ||
            firstInvalid ||
            firstErr.previousElementSibling ||
            firstErr;
          target.focus && target.focus();
          target.scrollIntoView && target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      // Verify security challenge before opening confirmation preview
      if (activeSecurityMode === 'turnstile' && activeTurnstileSiteKey && turnstileWidgets.has(form)) {
        let tToken = '';
        try {
          tToken = window.turnstile ? (window.turnstile.getResponse(turnstileWidgets.get(form)) || '') : '';
        } catch (_) {}
        if (!tToken) {
          showSubmitError(form, 'Please complete the security verification check before submitting.');
          return;
        }
      } else if (captchaWidgets.has(form)) {
        const capState = captchaWidgets.get(form);
        const capVal = (capState.inputEl ? capState.inputEl.value : '')
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
        if (!capState.token) {
          capState.refresh();
          showSubmitError(form, 'A fresh security verification code was loaded. Please enter the 5 characters shown.');
          if (capState.inputEl) capState.inputEl.focus();
          return;
        }
        if (capVal.length !== 5) {
          if (capState.inputEl) {
            capState.inputEl.style.borderColor = '#C53B27';
            capState.inputEl.focus();
          }
          showSubmitError(form, 'Please enter the 5-character security code shown in the verification box.');
          return;
        }
      }

      clearSubmitError(form);
      showConfirmationModal(form, function () {
        submitForm(form);
      });
    });
  }

  /* ── Pre-Submit Confirmation Preview Modal ── */
  function injectConfirmModalStyles() {
    if (document.getElementById('rw-confirm-modal-styles')) return;
    const style = document.createElement('style');
    style.id = 'rw-confirm-modal-styles';
    style.textContent = [
      '.rw-cm-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(41,33,29,0.56);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:1rem;opacity:0;transition:opacity 0.18s ease;}',
      '.rw-cm-backdrop.is-visible{opacity:1;}',
      '.rw-cm-dialog{background:#FFFFFF;color:var(--color-brown,#29211D);width:100%;max-width:560px;max-height:90vh;border-radius:14px;box-shadow:0 24px 60px rgba(25,20,17,0.28);border:1px solid rgba(188,161,138,0.4);display:flex;flex-direction:column;overflow:hidden;transform:translateY(8px) scale(0.985);transition:transform 0.18s ease;}',
      '.rw-cm-backdrop.is-visible .rw-cm-dialog{transform:translateY(0) scale(1);}',
      '.rw-cm-header{padding:1.25rem 1.4rem 1rem;border-bottom:1px solid #EAE4DC;background:#FAF7F3;display:flex;align-items:flex-start;justify-content:space-between;gap:1rem;}',
      '.rw-cm-eyebrow{font-size:0.7rem;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:var(--color-teal,#3892A9);margin:0 0 0.25rem;}',
      '.rw-cm-title{font-family:var(--font-serif,Georgia,serif);font-size:1.35rem;line-height:1.25;margin:0;color:var(--color-brown,#29211D);}',
      '.rw-cm-subtitle{font-size:0.84rem;color:var(--color-text-muted,#6B625B);margin:0.35rem 0 0;line-height:1.45;}',
      '.rw-cm-close{background:transparent;border:1px solid transparent;border-radius:8px;width:32px;height:32px;font-size:1.25rem;line-height:1;color:#6B625B;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;transition:background 0.15s ease,color 0.15s ease;}',
      '.rw-cm-close:hover{background:#EFE9E1;color:#29211D;}',
      '.rw-cm-body{padding:1.1rem 1.4rem;overflow-y:auto;flex:1 1 auto;}',
      '.rw-cm-list{margin:0;padding:0;list-style:none;border:1px solid #EAE4DC;border-radius:10px;overflow:hidden;background:#FFFFFF;}',
      '.rw-cm-row{display:grid;grid-template-columns:165px 1fr;gap:0.65rem 1rem;padding:0.7rem 0.95rem;border-bottom:1px solid #F2EDE6;font-size:0.875rem;line-height:1.45;align-items:baseline;}',
      '.rw-cm-row:last-child{border-bottom:none;}',
      '.rw-cm-row:nth-child(even){background:#FCFBF9;}',
      '.rw-cm-label{font-weight:600;color:#5C524B;font-size:0.8rem;}',
      '.rw-cm-val{color:#29211D;word-break:break-word;white-space:pre-wrap;}',
      '.rw-cm-note{margin:0.85rem 0 0;font-size:0.78rem;color:#6B625B;line-height:1.45;}',
      '.rw-cm-footer{padding:1rem 1.4rem;border-top:1px solid #EAE4DC;background:#FAF7F3;display:flex;justify-content:flex-end;gap:0.75rem;flex-wrap:wrap;}',
      '.rw-cm-btn-back{background:#FFFFFF;color:#29211D;border:1.5px solid #D2C7BC;border-radius:8px;padding:0.65rem 1.15rem;font-family:inherit;font-size:0.875rem;font-weight:600;cursor:pointer;transition:background 0.15s ease,border-color 0.15s ease;}',
      '.rw-cm-btn-back:hover{background:#F5EFE8;border-color:#B5A799;}',
      '.rw-cm-btn-confirm{background:var(--color-teal,#3892A9);color:#FFFFFF;border:1.5px solid var(--color-teal,#3892A9);border-radius:8px;padding:0.65rem 1.35rem;font-family:inherit;font-size:0.875rem;font-weight:600;cursor:pointer;transition:filter 0.15s ease;}',
      '.rw-cm-btn-confirm:hover{filter:brightness(0.93);}',
      '@media (max-width:520px){.rw-cm-row{grid-template-columns:1fr;gap:0.2rem;}.rw-cm-footer{flex-direction:column-reverse;}.rw-cm-btn-back,.rw-cm-btn-confirm{width:100%;text-align:center;}}'
    ].join('\n');
    document.head.appendChild(style);
  }

  function buildConfirmationRows(form) {
    const fd = new FormData(form);
    const data = {};
    fd.forEach(function (val, key) {
      data[key] = typeof val === 'string' ? val.trim() : val;
    });

    const rows = [];
    function addRow(label, value) {
      if (value === undefined || value === null) return;
      const str = String(value).trim();
      if (!str) return;
      rows.push({ label: label, value: str });
    }

    if (form.id === 'tax-inquiry-form') {
      const filingTypeLabel = data.selfEmployed === 'yes'
        ? 'Self-Employed | 1099 (Starting at $250+)'
        : 'Individual Taxes | W-2 (Starting at $100+)';
      const taxYearMap = { prior: 'Prior Year / Multiple Years' };
      const filingStatusMap = {
        single: 'Single',
        mfj: 'Married Filing Jointly',
        mfs: 'Married Filing Separately',
        hoh: 'Head of Household',
        qss: 'Qualifying Surviving Spouse',
        'not-sure': 'Not Sure'
      };
      const w2Map = { '0': '0', '1-6': '1–6 (Standard)', '7+': '7+' };
      const yesNoMap = { yes: 'Yes', no: 'No', 'not-sure': 'Not sure' };

      addRow('Filing Type', filingTypeLabel);
      addRow('Full Name', data.fullName);
      addRow('Email Address', data.email);
      addRow('Phone Number', data.phone);
      addRow('Tax Year', taxYearMap[data.taxYear] || data.taxYear);
      addRow('Filing Status', filingStatusMap[data.filingStatus] || data.filingStatus);
      addRow('W-2 Forms', w2Map[data.w2Count] || data.w2Count);
      addRow('Self-Employed / 1099', data.selfEmployed === 'yes' ? 'Yes (Schedule C income)' : (yesNoMap[data.selfEmployed] || data.selfEmployed));
      addRow('Other Tax Forms / Income', yesNoMap[data.otherIncome] || data.otherIncome);
      addRow('Location', data.states || [data.manualCity || data.city, data.stateName, data.countryName].filter(Boolean).join(', '));
      return rows;
    }

    if (form.id === 'firm-support-form') {
      addRow('Firm / Practice Name', data.practiceName);
      addRow('Full Name & Title', data.fullName);
      addRow('Professional Email', data.email);
      addRow('Direct Phone', data.phone);
      addRow('Practice Type', data.firmType);
      addRow('Primary Tax Software', data.software);
      addRow('Estimated Volume / Hours', data.volume);
      addRow('Back-Office Needs / Notes', data.message);
      return rows;
    }

    // Contact & general inquiry forms
    const subjectLabels = {
      'tax-inquiry': 'Tax Preparation Inquiry',
      bookkeeping: 'Bookkeeping',
      'digital-services': 'Digital Services',
      general: 'General Question'
    };
    addRow('Full Name', data.fullName || data.name);
    addRow('Email Address', data.email);
    addRow('Phone Number', data.phone);
    if (data.subject) {
      addRow('Topic / Subject', subjectLabels[data.subject] || data.subject);
    } else if (data.service) {
      addRow('Service', data.service);
    }
    addRow('Message', data.message);
    return rows;
  }

  function showConfirmationModal(form, onConfirm) {
    injectConfirmModalStyles();

    const prev = document.getElementById('rw-confirm-modal');
    if (prev) prev.remove();

    const rows = buildConfirmationRows(form);
    const prevOverflow = document.body.style.overflow;

    const backdrop = document.createElement('div');
    backdrop.id = 'rw-confirm-modal';
    backdrop.className = 'rw-cm-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'rw-cm-title');

    const dialog = document.createElement('div');
    dialog.className = 'rw-cm-dialog';

    const header = document.createElement('div');
    header.className = 'rw-cm-header';

    const titleWrap = document.createElement('div');
    const eyebrow = document.createElement('p');
    eyebrow.className = 'rw-cm-eyebrow';
    eyebrow.textContent = 'Review Your Details';

    const title = document.createElement('h2');
    title.id = 'rw-cm-title';
    title.className = 'rw-cm-title';
    title.textContent = 'Confirm Before Submitting';

    const subtitle = document.createElement('p');
    subtitle.className = 'rw-cm-subtitle';
    subtitle.textContent = 'Please double-check your details below. If you need to fix anything, click Go Back & Edit.';

    titleWrap.appendChild(eyebrow);
    titleWrap.appendChild(title);
    titleWrap.appendChild(subtitle);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'rw-cm-close';
    closeBtn.setAttribute('aria-label', 'Close and edit form');
    closeBtn.textContent = '×';

    header.appendChild(titleWrap);
    header.appendChild(closeBtn);

    const body = document.createElement('div');
    body.className = 'rw-cm-body';

    const list = document.createElement('ul');
    list.className = 'rw-cm-list';

    rows.forEach(function (item) {
      const li = document.createElement('li');
      li.className = 'rw-cm-row';

      const lbl = document.createElement('span');
      lbl.className = 'rw-cm-label';
      lbl.textContent = item.label;

      const val = document.createElement('span');
      val.className = 'rw-cm-val';
      val.textContent = item.value;

      li.appendChild(lbl);
      li.appendChild(val);
      list.appendChild(li);
    });

    const note = document.createElement('p');
    note.className = 'rw-cm-note';
    note.textContent = 'Note: Once confirmed, your inquiry will be sent to our team and a confirmation email will be dispatched.';

    body.appendChild(list);
    body.appendChild(note);

    const footer = document.createElement('div');
    footer.className = 'rw-cm-footer';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'rw-cm-btn-back';
    backBtn.textContent = '← Go Back & Edit';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'rw-cm-btn-confirm';
    confirmBtn.textContent = 'Confirm & Submit →';

    footer.appendChild(backBtn);
    footer.appendChild(confirmBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    document.body.style.overflow = 'hidden';

    requestAnimationFrame(function () {
      backdrop.classList.add('is-visible');
      backBtn.focus();
    });

    function closeModal(restoreFocus) {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.classList.remove('is-visible');
      document.body.style.overflow = prevOverflow;
      setTimeout(function () {
        backdrop.remove();
      }, 180);
      if (restoreFocus) {
        const submitBtn = form.querySelector('[type="submit"]');
        if (submitBtn) submitBtn.focus();
      }
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal(true);
      }
    }

    document.addEventListener('keydown', onKeyDown);
    closeBtn.addEventListener('click', function () { closeModal(true); });
    backBtn.addEventListener('click', function () { closeModal(true); });
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) closeModal(true);
    });
    confirmBtn.addEventListener('click', function () {
      closeModal(false);
      onConfirm();
    });
  }

  /* ── Error & 30-Minute Per-Form Legitimate Follow-Up Card ── */
  function getOrCreateErrorBox(form) {
    let errBox = form.querySelector('.form-submit-error');
    if (!errBox) {
      errBox = document.createElement('div');
      errBox.className = 'form-submit-error notice notice--warning';
      errBox.setAttribute('role', 'alert');
      errBox.style.cssText = 'margin-bottom: 1rem; padding: 0.95rem 1.1rem; border-radius: 8px; background: #FDF2F0; color: #C53B27; border: 1px solid #F9D2CB; font-size: 0.875rem; line-height: 1.5;';
      const submitBtn = form.querySelector('[type="submit"]');
      if (submitBtn && submitBtn.parentNode) {
        submitBtn.parentNode.insertBefore(errBox, submitBtn);
      } else {
        form.appendChild(errBox);
      }
    }
    return errBox;
  }

  function showSubmitError(form, message) {
    const errBox = getOrCreateErrorBox(form);
    errBox.style.background = '#FDF2F0';
    errBox.style.color = '#C53B27';
    errBox.style.borderColor = '#F9D2CB';
    errBox.textContent = message;
    errBox.hidden = false;
    errBox.scrollIntoView && errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function showRateLimitFollowUpCard(form, message, payload) {
    const errBox = getOrCreateErrorBox(form);
    errBox.style.background = '#F3F9FB';
    errBox.style.color = '#29211D';
    errBox.style.borderColor = '#B6DCE5';
    errBox.innerHTML = '';

    const title = document.createElement('strong');
    title.style.display = 'block';
    title.style.marginBottom = '0.35rem';
    title.style.color = '#29211D';
    title.textContent = 'Recent Inquiry Already Logged — Send Direct Follow-Up';

    const desc = document.createElement('p');
    desc.style.margin = '0 0 0.75rem 0';
    desc.textContent =
      message +
      ' If you have additional notes or an urgent question, you can email our team directly with your inquiry details pre-filled:';

    const subj = encodeURIComponent(`Inquiry Follow-Up: ${payload.service_requested || payload.type} — ${payload.name}`);
    const bodyLines = [
      `Name: ${payload.name}`,
      `Email: ${payload.email}`,
      payload.phone ? `Phone: ${payload.phone}` : '',
      `Service: ${payload.service_requested || payload.type}`,
      payload.details?.message ? `\nDetails:\n${payload.details.message}` : ''
    ].filter(Boolean).join('\n');

    const mailLink = document.createElement('a');
    mailLink.href = `mailto:${followUpEmailAddress}?subject=${subj}&body=${encodeURIComponent(bodyLines)}`;
    mailLink.className = 'btn btn--primary btn--sm';
    mailLink.style.display = 'inline-flex';
    mailLink.textContent = `Send Direct Email to ${followUpEmailAddress} →`;

    errBox.appendChild(title);
    errBox.appendChild(desc);
    errBox.appendChild(mailLink);
    errBox.hidden = false;
    errBox.scrollIntoView && errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function clearSubmitError(form) {
    const errBox = form.querySelector('.form-submit-error');
    if (errBox) {
      errBox.hidden = true;
      errBox.textContent = '';
    }
  }

  async function submitForm(form) {
    const btn = form.querySelector('[type="submit"]');
    const successEl = document.getElementById('form-success');

    clearSubmitError(form);

    const formData = new FormData(form);
    const data = {};
    formData.forEach((val, key) => { data[key] = val; });

    // 1) Require Cloudflare Turnstile token if live Turnstile widget is rendered
    let turnstileToken = data['cf-turnstile-response'] || '';
    if (!turnstileToken && window.turnstile && turnstileWidgets.has(form)) {
      try {
        turnstileToken = window.turnstile.getResponse(turnstileWidgets.get(form)) || '';
      } catch (_) {}
    }

    if (activeSecurityMode === 'turnstile' && activeTurnstileSiteKey && turnstileWidgets.has(form) && !turnstileToken) {
      showSubmitError(form, 'Please complete the security verification check before submitting.');
      return;
    }

    // 2) Require Built-in Cryptographic SVG CAPTCHA if rendered
    let captchaToken = '';
    let captchaAnswer = '';
    if (captchaWidgets.has(form)) {
      const capState = captchaWidgets.get(form);
      captchaToken = capState.token || '';
      captchaAnswer = (capState.inputEl ? capState.inputEl.value : '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');

      if (!captchaToken) {
        await capState.refresh();
        showSubmitError(form, 'A fresh security verification code was loaded. Please enter the 5 characters shown.');
        if (capState.inputEl) capState.inputEl.focus();
        return;
      }

      if (captchaAnswer.length !== 5) {
        if (capState.inputEl) {
          capState.inputEl.style.borderColor = '#C53B27';
          capState.inputEl.focus();
        }
        showSubmitError(form, 'Please enter the 5-character security code shown in the verification box.');
        return;
      }
    }

    if (btn) {
      btn.disabled = true;
      btn.setAttribute('data-original', btn.textContent);
      btn.textContent = 'Sending…';
    }

    try {
      // Ensure form token was fetched if page loaded offline briefly
      if (!serverFormToken) {
        const cfgRes = await fetch('/api/inquiries?action=config', { credentials: 'same-origin' }).catch(() => null);
        if (cfgRes && cfgRes.ok) {
          const cfg = await cfgRes.json().catch(() => ({}));
          serverFormToken = cfg.formToken || null;
        }
      }

      const isTax = form.id === 'tax-inquiry-form';
      const isFirm = form.id === 'firm-support-form';
      const taxType = data.selfEmployed === 'yes' ? '1099_tax' : 'w2_tax';
      const subjectMap = {
        'tax-inquiry': 'w2_tax',
        'bookkeeping': 'bookkeeping',
        'digital-services': 'digital_services',
        'general': 'general_contact'
      };
      const contactType = subjectMap[data.subject] || data.service || 'general_contact';

      const cleanDetails = Object.assign({}, data);
      delete cleanDetails._hp;
      delete cleanDetails.website_url;
      delete cleanDetails['cf-turnstile-response'];

      let inquiryName = data.fullName || data.name || 'Anonymous Client';
      let inquiryType = contactType;
      let serviceRequested = data.subject || data.service || 'General Inquiry';

      if (isTax) {
        inquiryType = taxType;
        serviceRequested = taxType === '1099_tax' ? 'Self-Employed / 1099 Tax Return' : 'Individual Tax Return (W-2)';
      } else if (isFirm) {
        inquiryType = 'firm_support';
        inquiryName = data.practiceName
          ? `${data.practiceName} (${data.fullName || 'Primary Contact'})`
          : (data.fullName || 'Firm Inquiry');
        serviceRequested = data.firmType
          ? `Firm Support (${data.firmType})`
          : 'Tax Firm Back-Office Support';
      }

      const payload = {
        name: inquiryName,
        email: data.email || '',
        phone: data.phone || '',
        type: inquiryType,
        service_requested: serviceRequested,
        details: cleanDetails,
        _hp: data._hp || '',
        website_url: data.website_url || '',
        _ft: serverFormToken || '',
        turnstileToken: turnstileToken,
        captchaToken: captchaToken,
        captchaAnswer: captchaAnswer
      };

      const isFileProtocol = window.location.protocol === 'file:';
      const endpoints = isFileProtocol
        ? ['http://localhost:3000/api/inquiries', 'https://rockwellwebsite.vercel.app/api/inquiries']
        : ['/api/inquiries'];

      let res = null;
      let lastErr = null;
      for (const endpoint of endpoints) {
        try {
          res = await fetch(endpoint, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          break;
        } catch (e) {
          lastErr = e;
        }
      }

      if (!res) {
        throw lastErr || new Error('Unable to reach API server.');
      }

      const resData = await res.json().catch(() => ({}));

      if (!res.ok || !resData.success) {
        if (window.turnstile && turnstileWidgets.has(form)) {
          try { window.turnstile.reset(turnstileWidgets.get(form)); } catch (_) {}
        }
        if (captchaWidgets.has(form)) {
          try { await captchaWidgets.get(form).refresh(); } catch (_) {}
        }

        if (res.status === 429) {
          if (resData.followUpEmail) followUpEmailAddress = resData.followUpEmail;
          showRateLimitFollowUpCard(
            form,
            resData.error || 'Only one submission per form is permitted every 30 minutes. You may still submit a different service form.',
            payload
          );
          return;
        }

        const msg = resData.error || `Submission failed (HTTP ${res.status}). Please try again.`;
        showSubmitError(form, msg);
        return;
      }

      form.style.display = 'none';

      const preElements = [
        document.querySelector('.tax-form-header'),
        document.querySelector('.tax-path-selector'),
        document.querySelector('.tax-form-security-notice'),
        document.querySelector('.contact-topics'),
        document.querySelector('.firm-intro')
      ];
      preElements.forEach(function (el) {
        if (el) el.style.display = 'none';
      });

      if (successEl) {
        successEl.hidden = false;
        successEl.style.display = 'block';
        successEl.setAttribute('tabindex', '-1');
        successEl.focus({ preventScroll: true });
        successEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      showSubmitError(
        form,
        'Unable to submit your inquiry right now. Please check your connection and try again.'
      );
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = btn.getAttribute('data-original') || 'Submit';
      }
    }
  }

  function init() {
    document.querySelectorAll('form[data-validate], #contact-form, #tax-inquiry-form, #firm-support-form').forEach(initForm);
    initSecurityConfig();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.RockwellForms = { init: initForm };

})();
