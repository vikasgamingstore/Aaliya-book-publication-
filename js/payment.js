// ============================================================
// Registration fee payment page
// ============================================================

let paymentRegistration = null;

function getQueryParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}

async function loadPaymentPage() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) { window.location.href = "login.html?next=payment.html" + window.location.search; return; }

  const regId = getQueryParam("reg");
  const box = document.getElementById("payment-project-box");

  let query = supabaseClient
    .from("registrations")
    .select("*, projects(project_name, registration_fee, gateway_link)")
    .eq("customer_id", session.user.id);

  if (regId) query = query.eq("id", regId);
  else query = query.in("registration_payment_status", ["pending", "rejected"]);

  const { data: regs } = await query.order("created_at", { ascending: false }).limit(1);
  paymentRegistration = regs && regs[0];

  if (!paymentRegistration) {
    box.innerHTML = '<p>No pending payment found. <a href="dashboard.html#project">Choose a project plan</a> first.</p>';
    document.getElementById("payment-form").style.display = "none";
    const ct = document.getElementById("confirm-title"); if (ct) ct.style.display = "none";
    return;
  }

  const p = paymentRegistration.projects || {};
  box.innerHTML = `
    <h3 class="mt-0">${escHtml(p.project_name) || "Project"}</h3>
    <div class="info-grid">
      <div><span>Registration ID</span><strong>${escHtml(paymentRegistration.registration_number) || "Pending approval"}</strong></div>
      <div><span>Registration Fee</span><strong>₹${p.registration_fee || 0}</strong></div>
      <div><span>Payment Status</span><strong class="status-badge status-${escHtml(paymentRegistration.registration_payment_status)}">${escHtml((paymentRegistration.registration_payment_status || "pending").replace(/_/g," "))}</strong></div>
    </div>
    ${paymentRegistration.payment_remarks ? `<p class="form-msg error">Admin remark: ${escHtml(paymentRegistration.payment_remarks)}</p>` : ""}
  `;

  applyPaymentOptions();

  if (paymentRegistration.registration_payment_status === "under_verification" || paymentRegistration.registration_payment_status === "approved") {
    // already submitted: nothing more to do here, so open the profile (Home shows the verification status)
    window.location.replace("dashboard.html#home");
    return;
  }
}


// ---------- Payment options (admin ON/OFF switches + per-project gateway link) ----------
async function applyPaymentOptions() {
  const gwBox = document.getElementById("gateway-box");
  const gwBtn = document.getElementById("gateway-pay-btn");
  const upiSection = document.getElementById("upi-section");
  const orUpi = document.getElementById("or-upi-title");
  const noMethod = document.getElementById("no-method-box");
  const rzBox = document.getElementById("razorpay-box");
  if (!paymentRegistration) return;

  const { data: cs } = await supabaseClient.from("company_settings")
    .select("payment_gateway_enabled, payment_upi_enabled, razorpay_enabled").eq("id", 1).single();
  const gwOn  = cs?.payment_gateway_enabled !== false;
  const upiOn = cs?.payment_upi_enabled !== false;
  const rzOn  = cs?.razorpay_enabled !== false;

  const link = (paymentRegistration.projects?.gateway_link || "").trim();
  const gwValid = gwOn && /^https:\/\//i.test(link);
  const showUpi = upiOn;

  // Razorpay (instant, auto-confirmed)
  const fee = Number(paymentRegistration.projects?.registration_fee || 0);
  const rzValid = rzOn && fee > 0 && typeof Razorpay !== "undefined";
  if (rzBox) {
    rzBox.style.display = rzValid ? "block" : "none";
    if (rzValid) {
      const rzAmt = document.getElementById("razorpay-amount-display");
      if (rzAmt) rzAmt.textContent = "\u20B9" + fee.toLocaleString("en-IN");
      const rzBtn = document.getElementById("razorpay-pay-btn");
      if (rzBtn && !rzBtn.dataset.bound) {
        rzBtn.dataset.bound = "1";
        rzBtn.addEventListener("click", startRazorpayPayment);
      }
    }
  }
  // "Or pay manually" heading only when another method is also visible
  const orManual = document.getElementById("or-manual-title");
  if (orManual) orManual.style.display = (rzValid && (gwValid || showUpi)) ? "block" : "none";

  if (gwBox) {
    gwBox.style.display = gwValid ? "block" : "none";
    if (gwValid) {
      const amt = document.getElementById("gateway-amount-display");
      if (amt) amt.textContent = "\u20B9" + fee.toLocaleString("en-IN");
      if (gwBtn) gwBtn.href = link;
    }
  }
  const upiTitle = document.getElementById("upi-title");
  if (upiTitle) upiTitle.style.display = gwValid ? "none" : "block";
  if (orUpi) orUpi.style.display = (gwValid && showUpi) ? "block" : "none";
  if (upiSection) upiSection.style.display = showUpi ? "block" : "none";
  if (noMethod) noMethod.style.display = (!rzValid && !gwValid && !showUpi) ? "block" : "none";

  // If only Razorpay is available, the manual UTR form is not needed
  if (rzValid && !gwValid && !showUpi) {
    const form = document.getElementById("payment-form");
    const ct = document.getElementById("confirm-title");
    if (form) form.style.display = "none";
    if (ct) ct.style.display = "none";
  }

  if (showUpi) renderDynamicQr();
}


// ---------- Wait for the server to confirm the payment ----------
// Covers customers who pay in a UPI app and come back to this page (or close it): the server confirms the payment
// in the background, so we check the registration every few seconds for up to 5 minutes.
let confirmPollTimer = null;
let confirmPollRegId = null;

async function checkRegistrationConfirmed() {
  if (!confirmPollRegId) return false;
  try {
    const { data } = await supabaseClient.from("registrations")
      .select("registration_payment_status").eq("id", confirmPollRegId).maybeSingle();
    if (data && data.registration_payment_status === "approved") {
      stopConfirmPolling();
      const msg = document.getElementById("razorpay-msg");
      if (msg) {
        msg.textContent = "Payment successful! Your registration is confirmed. Opening your profile...";
        msg.className = "form-msg ok";
      }
      setTimeout(() => window.location.replace("dashboard.html#home"), 1500);
      return true;
    }
  } catch (e) { /* network hiccup: try again on the next tick */ }
  return false;
}

function stopConfirmPolling() {
  if (confirmPollTimer) { clearInterval(confirmPollTimer); confirmPollTimer = null; }
  confirmPollRegId = null;
}

function startConfirmPolling(regId) {
  stopConfirmPolling();
  confirmPollRegId = regId;
  const started = Date.now();
  confirmPollTimer = setInterval(() => {
    if (Date.now() - started > 5 * 60 * 1000) { stopConfirmPolling(); return; }
    checkRegistrationConfirmed();
  }, 4000);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkRegistrationConfirmed();
});

// ---------- Razorpay checkout ----------
async function startRazorpayPayment() {
  const btn = document.getElementById("razorpay-pay-btn");
  const msg = document.getElementById("razorpay-msg");
  const resetBtn = () => { btn.disabled = false; btn.textContent = "Pay Now"; };
  msg.textContent = ""; msg.className = "form-msg";
  if (!paymentRegistration) return;

  btn.disabled = true; btn.textContent = "Please wait...";

  try {
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (!session) { window.location.href = "login.html?next=payment.html" + window.location.search; return; }

    const res = await fetch("/api/create-order", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
      body: JSON.stringify({ registration_id: paymentRegistration.id }),
    });
    const order = await res.json().catch(() => ({}));
    if (!res.ok || !order.order_id) {
      msg.textContent = order.error || "Could not start payment. Please try again.";
      msg.classList.add("error");
      resetBtn();
      return;
    }

    const rzp = new Razorpay({
      key: order.key_id,
      amount: order.amount,
      currency: order.currency || "INR",
      name: "Aaliya Book Publication",
      description: (order.project_name || "Project") + " - Registration Fee",
      order_id: order.order_id,
      prefill: { email: session.user.email || "" },
      theme: { color: "#12284C" },
      modal: {
        ondismiss: function () {
          resetBtn();
          // The customer may have paid in a UPI app and come back without the checkout finishing. Keep checking.
          msg.textContent = "If you have already paid, please wait. Your registration is confirmed automatically within a minute. Please do not pay again.";
          msg.className = "form-msg ok";
        },
      },
      handler: async function (resp) {
        btn.textContent = "Confirming payment...";
        try {
          const vRes = await fetch("/api/verify-payment", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
            }),
          });
          const v = await vRes.json().catch(() => ({}));
          if (vRes.ok && v.ok) {
            msg.textContent = "Payment successful! Your registration is confirmed. Opening your profile...";
            msg.classList.add("ok");
          } else {
            msg.textContent = (v.error || "Payment received. Confirmation may take a minute.") + " Opening your profile...";
            msg.classList.add("ok");
          }
        } catch (e) {
          msg.textContent = "Payment received. Confirmation may take a minute. Opening your profile...";
          msg.classList.add("ok");
        }
        setTimeout(() => window.location.replace("dashboard.html#home"), 1800);
      },
    });
    rzp.on("payment.failed", function (r) {
      msg.textContent = "Payment failed" + (r && r.error && r.error.description ? ": " + r.error.description : ".") + " Please try again.";
      msg.classList.add("error");
      resetBtn();
    });
    rzp.open();
    startConfirmPolling(paymentRegistration.id);
  } catch (e) {
    msg.textContent = "Something went wrong. Please try again.";
    msg.classList.add("error");
    resetBtn();
  }
}


// ---------- Dynamic UPI QR (project ki fee ke hisaab se) ----------
function buildUpiLink(upiId, payeeName, amount, note) {
  const p = new URLSearchParams();
  p.set("pa", upiId);                       // payee UPI ID
  p.set("pn", payeeName || "Aaliya Book Publication");
  p.set("am", Number(amount).toFixed(2));   // exact amount — app me pehle se bhar jaata hai
  p.set("cu", "INR");
  if (note) p.set("tn", note);
  return "upi://pay?" + p.toString();
}

async function renderDynamicQr() {
  if (!paymentRegistration) return;

  const fee = Number(paymentRegistration.projects?.registration_fee || 0);
  const amountBox = document.getElementById("pay-amount-display");
  if (amountBox) amountBox.textContent = "₹" + fee.toLocaleString("en-IN");

  const { data: cs } = await supabaseClient.from("company_settings")
    .select("upi_id, company_name").eq("id", 1).single();

  const holder = document.getElementById("dynamic-qr");
  const payBtn = document.getElementById("upi-pay-btn");
  if (!holder) return;
  holder.innerHTML = "";

  if (!cs?.upi_id) {
    // UPI ID set nahi hai — admin ki uploaded static QR dikha dete hain
    holder.innerHTML = '<p class="field-hint">UPI details are not set up yet. Please contact us on WhatsApp.</p>';
    if (payBtn) payBtn.style.display = "none";
    return;
  }

  const note = "ABP " + (paymentRegistration.registration_number || "Registration Fee");
  const link = buildUpiLink(cs.upi_id, cs.company_name, fee, note);

  if (payBtn) payBtn.href = link;

  if (typeof QRCode !== "undefined") {
    new QRCode(holder, {
      text: link,
      width: 190,
      height: 190,
      colorDark: "#12284C",
      colorLight: "#ffffff",
      correctLevel: QRCode.CorrectLevel.M,
    });
  }
}

async function handlePaymentSubmit(e) {
  e.preventDefault();
  const utr = document.getElementById("pay-utr").value.trim();
  const file = document.getElementById("pay-screenshot").files[0];
  const msg = document.getElementById("payment-msg");
  msg.textContent = ""; msg.className = "form-msg";
  const restoreBtn = typeof lockSubmitButton === "function" ? lockSubmitButton(e.target, "Submitting...") : () => {};

  if (!paymentRegistration) return;

  let screenshotUrl = null;
  if (file) {
    const fileError = validateUploadFile(file);
    if (fileError) { msg.textContent = fileError; msg.classList.add("error"); restoreBtn(); return; }

    const { data: { session } } = await supabaseClient.auth.getSession();
    const safeName = file.name.replace(/[^\w\-. ()]/g, "_");
    const path = `${session.user.id}/${paymentRegistration.id}/payment_screenshot/${Date.now()}_${safeName}`;
    const { error: uploadError } = await supabaseClient.storage.from("customer-uploads").upload(path, file);
    if (uploadError) { msg.textContent = "Screenshot upload failed: " + uploadError.message; msg.classList.add("error"); restoreBtn(); return; }
    screenshotUrl = path;   // private path; admins view it through a signed URL

    await supabaseClient.from("documents").insert({
      customer_id: session.user.id,
      registration_id: paymentRegistration.id,
      doc_type: "payment_screenshot",
      file_url: path,
      file_name: safeName,
    });
  }

  const { error } = await supabaseClient.from("registrations").update({
    registration_utr: utr,
    payment_screenshot_url: screenshotUrl,
    registration_payment_status: "under_verification",
    updated_at: new Date().toISOString(),
  }).eq("id", paymentRegistration.id);

  if (error) { msg.textContent = error.message; msg.classList.add("error"); restoreBtn(); return; }

  msg.textContent = "Payment confirmation submitted! Opening your profile...";
  msg.classList.add("ok");
  document.getElementById("payment-form").style.display = "none";
  const t = document.getElementById("confirm-title"); if (t) t.style.display = "none";
  setTimeout(() => window.location.replace("dashboard.html#home"), 1200);
}

document.addEventListener("DOMContentLoaded", () => {
  loadPaymentPage();
  document.getElementById("payment-form")?.addEventListener("submit", handlePaymentSubmit);
});
