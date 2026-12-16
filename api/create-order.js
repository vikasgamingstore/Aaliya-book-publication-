// ============================================================
// POST /api/create-order
// Body: { registration_id }   Header: Authorization: Bearer <supabase user JWT>
// Amount is read from the database (project registration_fee) — never from the browser.
// ============================================================
const SB = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const KEY_ID = process.env.RAZORPAY_KEY_ID;
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const SERVER_SECRET = process.env.PAYMENT_SERVER_SECRET;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    if (!SB || !ANON || !KEY_ID || !KEY_SECRET || !SERVER_SECRET) {
      return res.status(500).json({ error: "Payment is not configured yet." });
    }

    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return res.status(401).json({ error: "Please login again." });

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const regId = String(body.registration_id || "");
    if (!UUID_RE.test(regId)) return res.status(400).json({ error: "Invalid registration." });

    const userHeaders = { apikey: ANON, Authorization: "Bearer " + token };

    // 1) Registration (row-level security makes sure it belongs to this logged-in customer)
    const rRes = await fetch(
      `${SB}/rest/v1/registrations?id=eq.${regId}&select=id,registration_number,registration_payment_status,projects(project_name,registration_fee)`,
      { headers: userHeaders }
    );
    const rows = await rRes.json();
    const reg = Array.isArray(rows) ? rows[0] : null;
    if (!reg) return res.status(404).json({ error: "Registration not found." });
    if (reg.registration_payment_status === "approved") {
      return res.status(400).json({ error: "This registration is already paid." });
    }

    // 2) Admin ON/OFF switch
    const sRes = await fetch(`${SB}/rest/v1/company_settings?id=eq.1&select=razorpay_enabled`, { headers: { apikey: ANON } });
    const sRows = await sRes.json();
    if (Array.isArray(sRows) && sRows[0] && sRows[0].razorpay_enabled === false) {
      return res.status(403).json({ error: "Online payment is currently unavailable." });
    }

    // 3) Amount from DB (in paise)
    const fee = Number(reg.projects && reg.projects.registration_fee);
    const amount = Math.round(fee * 100);
    if (!fee || fee <= 0 || !Number.isFinite(amount)) {
      return res.status(400).json({ error: "Invalid registration fee." });
    }

    // 4) Create Razorpay order
    const rzRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + Buffer.from(KEY_ID + ":" + KEY_SECRET).toString("base64"),
      },
      body: JSON.stringify({
        amount,
        currency: "INR",
        receipt: ("reg_" + regId.slice(0, 8) + "_" + Date.now()).slice(0, 40),
        notes: {
          registration_id: regId,
          registration_number: reg.registration_number || "",
        },
      }),
    });
    const order = await rzRes.json();
    if (!rzRes.ok || !order.id) {
      console.error("Razorpay order error:", JSON.stringify(order));
      return res.status(502).json({ error: "Could not start payment. Please try again." });
    }

    // 5) Remember which order belongs to this registration
    const aRes = await fetch(`${SB}/rest/v1/rpc/razorpay_attach_order`, {
      method: "POST",
      headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ p_reg: regId, p_order: order.id, p_secret: SERVER_SECRET }),
    });
    if (!aRes.ok) {
      console.error("attach_order failed:", await aRes.text());
      return res.status(500).json({ error: "Could not start payment. Please try again." });
    }

    return res.status(200).json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      key_id: KEY_ID,
      project_name: (reg.projects && reg.projects.project_name) || "Project",
    });
  } catch (e) {
    console.error("create-order error:", e);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};
        
