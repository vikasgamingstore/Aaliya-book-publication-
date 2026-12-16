// ============================================================
// POST /api/verify-payment
// Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
// Verifies the Razorpay signature on the server, then approves the registration.
// ============================================================
const crypto = require("crypto");

const SB = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const SERVER_SECRET = process.env.PAYMENT_SERVER_SECRET;

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    if (!SB || !ANON || !KEY_SECRET || !SERVER_SECRET) {
      return res.status(500).json({ error: "Payment is not configured yet." });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const orderId = String(body.razorpay_order_id || "");
    const paymentId = String(body.razorpay_payment_id || "");
    const signature = String(body.razorpay_signature || "");
    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({ error: "Missing payment details." });
    }

    // Signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret)
    const expected = crypto.createHmac("sha256", KEY_SECRET).update(orderId + "|" + paymentId).digest("hex");
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(signature, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(400).json({ error: "Payment verification failed." });
    }

    const cRes = await fetch(`${SB}/rest/v1/rpc/razorpay_confirm_payment`, {
      method: "POST",
      headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ p_order: orderId, p_payment: paymentId, p_secret: SERVER_SECRET }),
    });
    if (!cRes.ok) {
      console.error("confirm_payment failed:", await cRes.text());
      return res.status(500).json({ error: "Payment received but confirmation is delayed. It will update shortly." });
    }
    const result = await cRes.json();
    if (result === "not_found") {
      return res.status(404).json({ error: "Order not found." });
    }
    return res.status(200).json({ ok: true, result });
  } catch (e) {
    console.error("verify-payment error:", e);
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  }
};
