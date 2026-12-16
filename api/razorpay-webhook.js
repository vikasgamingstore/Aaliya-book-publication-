// ============================================================
// POST /api/razorpay-webhook
// Backup path: confirms the payment even if the customer closes the page after paying.
// Razorpay dashboard -> Webhooks: events payment.captured + order.paid
// ============================================================
const crypto = require("crypto");

const SB = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;
const SERVER_SECRET = process.env.PAYMENT_SERVER_SECRET;

// Raw body is required to verify the signature
async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");

  try {
    if (!SB || !ANON || !WEBHOOK_SECRET || !SERVER_SECRET) return res.status(500).send("Not configured");

    const raw = await readRawBody(req);
    const signature = String(req.headers["x-razorpay-signature"] || "");
    const expected = crypto.createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(signature, "utf8");
    if (!signature || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(400).send("Invalid signature");
    }

    const event = JSON.parse(raw.toString("utf8"));
    const type = event.event;
    if (type !== "payment.captured" && type !== "order.paid") {
      return res.status(200).send("Ignored");
    }

    const pay = event.payload && event.payload.payment && event.payload.payment.entity;
    const orderId = pay && pay.order_id;
    const paymentId = pay && pay.id;
    if (!orderId || !paymentId) return res.status(200).send("No payment");

    const cRes = await fetch(`${SB}/rest/v1/rpc/razorpay_confirm_payment`, {
      method: "POST",
      headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ p_order: orderId, p_payment: paymentId, p_secret: SERVER_SECRET }),
    });
    if (!cRes.ok) {
      console.error("webhook confirm failed:", await cRes.text());
      return res.status(500).send("Retry"); // Razorpay will retry
    }
    return res.status(200).send("OK");
  } catch (e) {
    console.error("webhook error:", e);
    return res.status(500).send("Error");
  }
};
